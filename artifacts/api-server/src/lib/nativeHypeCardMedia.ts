import { athleteCardMediaTable, type PoolClient } from "@workspace/db";
import { NativeLinkError, type NativeIdentity } from "./nativeIdentity";
import { nativeAthletePhoto } from "./nativeAthletePhoto";
import { hasActivePaidEntitlement } from "./accountLifecycle";
import { InvalidAthleteInvitePhotoError, sanitizeAthleteInvitePhoto } from "./athleteInvitePhoto";
import { ObjectNotFoundError, ObjectStorageService } from "./objectStorage";

const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const MAX_VIDEO_SIZE = 35 * 1024 * 1024;
const MAX_VIDEO_DURATION_MS = 60_000;
const FREE_PHOTO_LIMIT = 3;
const PAID_PHOTO_LIMIT = 10;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_TYPES = new Set(["video/mp4"]);

type MediaRow = typeof athleteCardMediaTable.$inferSelect;
export type NativeHypeCardMediaItem = Pick<
  MediaRow, "id" | "mediaType" | "contentType" | "size" | "durationMs" | "createdAt"
>;
export type NativeHypeCardMediaState = {
  items: NativeHypeCardMediaItem[];
  photoLimit: number;
  paid: boolean;
};
type MediaInput = { mediaType: "photo" | "video"; contentType: string; durationMs?: number };
type Storage = Pick<
  ObjectStorageService,
  "savePrivateObjectEntity" | "trySetObjectEntityAclPolicy" | "deleteObjectEntity" | "getObjectEntityFile"
>;

const defaultStorage = new ObjectStorageService();

export function createNativeHypeCardMediaService(dependencies: {
  storage?: Storage;
  paidEntitlement?: typeof hasActivePaidEntitlement;
} = {}) {
  const storage = dependencies.storage ?? defaultStorage;
  const paidEntitlement = dependencies.paidEntitlement ?? hasActivePaidEntitlement;

  async function listForCard(tx: PoolClient, cardId: string) {
    const { rows } = await tx.query<NativeHypeCardMediaItem>(
      `SELECT id, media_type AS "mediaType", content_type AS "contentType",
              size, duration_ms AS "durationMs", created_at AS "createdAt"
       FROM athlete_card_media WHERE invite_id=$1
       ORDER BY CASE WHEN media_type='photo' THEN 0 ELSE 1 END, created_at ASC`,
      [cardId],
    );
    return rows;
  }

  return {
    async state(identity: NativeIdentity): Promise<NativeHypeCardMediaState> {
      return nativeAthletePhoto.withCard(identity, async (tx, card, owner) => {
        const [items, paid] = await Promise.all([
          listForCard(tx, card.id),
          paidEntitlement(owner),
        ]);
        return { items, photoLimit: paid ? PAID_PHOTO_LIMIT : FREE_PHOTO_LIMIT, paid };
      });
    },

    async save(identity: NativeIdentity, input: MediaInput, contents: Buffer): Promise<NativeHypeCardMediaItem> {
      const isPhoto = input.mediaType === "photo";
      const isVideo = input.mediaType === "video";
      if (isPhoto && (!PHOTO_TYPES.has(input.contentType) || contents.length < 1 || contents.length > MAX_PHOTO_SIZE)) {
        throw new NativeLinkError(400, "Choose a JPG, PNG, or WebP photo up to 5 MB.");
      }
      if (isVideo && (!VIDEO_TYPES.has(input.contentType) || contents.length < 1 || contents.length > MAX_VIDEO_SIZE
        || !Number.isInteger(input.durationMs) || !input.durationMs
        || input.durationMs < 1 || input.durationMs > MAX_VIDEO_DURATION_MS)) {
        throw new NativeLinkError(400, "Choose an MP4 video with audio up to 60 seconds and 35 MB.");
      }
      if (!isPhoto && !isVideo) throw new NativeLinkError(400, "Choose a photo or video for HYPE Card Media.");

      let newPath: string | null = null;
      let oldPaths: string[] = [];
      try {
        const item = await nativeAthletePhoto.withCard(identity, async (tx, card, owner) => {
          const paid = await paidEntitlement(owner);
          if (isVideo && !paid) {
            throw new NativeLinkError(403, "A paid plan is required to add a video to HYPE Card Media.");
          }

          if (isPhoto) {
            const { rows } = await tx.query<{ count: string }>(
              "SELECT count(*)::text AS count FROM athlete_card_media WHERE invite_id=$1 AND media_type='photo'",
              [card.id],
            );
            const photoLimit = paid ? PAID_PHOTO_LIMIT : FREE_PHOTO_LIMIT;
            if (Number(rows[0]?.count ?? 0) >= photoLimit) {
              throw new NativeLinkError(409, `This HYPE Card has reached its ${photoLimit}-photo limit.`);
            }
          }

          let contentType = input.contentType;
          let size = contents.length;
          let durationMs: number | null = isVideo ? input.durationMs! : null;
          let storedContents = contents;
          if (isPhoto) {
            try {
              const sanitized = await sanitizeAthleteInvitePhoto(contents, input.contentType);
              storedContents = sanitized.contents;
              contentType = sanitized.contentType;
              size = sanitized.contents.length;
            } catch (error) {
              if (error instanceof InvalidAthleteInvitePhotoError) throw new NativeLinkError(400, error.message);
              throw error;
            }
          }

          newPath = await storage.savePrivateObjectEntity(storedContents, contentType, owner);
          if (isVideo) {
            await storage.trySetObjectEntityAclPolicy(newPath, { owner, visibility: "private" });
            const { rows } = await tx.query<{ object_path: string }>(
              `DELETE FROM athlete_card_media
               WHERE invite_id=$1 AND media_type='video'
               RETURNING object_path`,
              [card.id],
            );
            oldPaths = rows.map((row) => row.object_path);
          }

          const { rows } = await tx.query<NativeHypeCardMediaItem>(
            `INSERT INTO athlete_card_media
              (invite_id, owner_clerk_user_id, media_type, object_path, content_type, size, duration_ms)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             RETURNING id, media_type AS "mediaType", content_type AS "contentType",
                       size, duration_ms AS "durationMs", created_at AS "createdAt"`,
            [card.id, owner, input.mediaType, newPath, contentType, size, durationMs],
          );
          await tx.query("UPDATE athlete_invites SET updated_at=NOW() WHERE id=$1", [card.id]);
          return rows[0]!;
        });
        newPath = null;
        await cleanup(oldPaths);
        return item;
      } catch (error) {
        if (newPath) await cleanup([newPath]);
        throw error;
      }
    },

    async remove(identity: NativeIdentity, mediaId: string): Promise<void> {
      let oldPath: string | null = null;
      await nativeAthletePhoto.withCard(identity, async (tx, card, owner) => {
        const { rows } = await tx.query<{ object_path: string }>(
          `DELETE FROM athlete_card_media
           WHERE id=$1 AND invite_id=$2 AND owner_clerk_user_id=$3
           RETURNING object_path`,
          [mediaId, card.id, owner],
        );
        if (!rows[0]) throw new NativeLinkError(404, "HYPE Card media not found.");
        oldPath = rows[0].object_path;
        await tx.query("UPDATE athlete_invites SET updated_at=NOW() WHERE id=$1", [card.id]);
      });
      if (oldPath) await cleanup([oldPath]);
    },

    async content(identity: NativeIdentity, mediaId: string): Promise<{ contents: Buffer; contentType: string } | null> {
      return nativeAthletePhoto.withCard(identity, async (tx, card, owner) => {
        const { rows } = await tx.query<{ object_path: string; content_type: string }>(
          `SELECT object_path, content_type FROM athlete_card_media
           WHERE id=$1 AND invite_id=$2 AND owner_clerk_user_id=$3`,
          [mediaId, card.id, owner],
        );
        const media = rows[0];
        if (!media) return null;
        const [contents] = await (await storage.getObjectEntityFile(media.object_path)).download();
        return { contents, contentType: media.content_type };
      });
    },
  };

  async function cleanup(paths: string[]) {
    await Promise.all([...new Set(paths)].map(async (path) => {
      try { await storage.deleteObjectEntity(path); } catch (error) {
        if (!(error instanceof ObjectNotFoundError)) { /* Unreferenced object cleanup is best effort. */ }
      }
    }));
  }
}

export const nativeHypeCardMedia = createNativeHypeCardMediaService();
