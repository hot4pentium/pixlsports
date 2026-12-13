import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { and, count, eq, gt, lte, sql } from "drizzle-orm";
import { Router, type IRouter, type Request } from "express";
import { createAthleteInviteIcon, InvalidAthleteInvitePhotoError, sanitizeAthleteInvitePhoto } from "../lib/athleteInvitePhoto";
import {
  ConfirmAthleteCardMediaBody,
  ConfirmAthleteCardMediaParams,
  ConfirmAthleteCardMediaResponse,
  ConfirmAthleteInvitePhotoBody,
  ConfirmAthleteInvitePhotoParams,
  ConfirmAthleteInvitePhotoResponse,
  CreateAthleteInviteFanFollowBody,
  CreateAthleteInviteFanFollowParams,
  CreateAthleteInviteFanFollowResponse,
  DeleteAthleteInviteFanFollowHeader,
  DeleteAthleteInviteFanFollowParams,
  GetAthleteInviteFanFollowHeader,
  GetAthleteInviteFanFollowParams,
  GetAthleteInviteFanFollowResponse,
  GetAthleteInviteFanBaseParams,
  GetAthleteInviteFanBaseResponse,
  GetAthleteInviteManifestParams,
  GetAthleteInviteManifestResponse,
  RemoveAthleteInvitePhotoParams,
  RequestAthleteInvitePhotoUploadUrlBody,
  RequestAthleteInvitePhotoUploadUrlParams,
  RequestAthleteInvitePhotoUploadUrlResponse,
  RequestAthleteCardMediaUploadUrlBody,
  RequestAthleteCardMediaUploadUrlParams,
  RequestAthleteCardMediaUploadUrlResponse,
  CancelAthleteCardMediaUploadParams,
  ServeAthleteInvitePhotoParams,
  ServeAthleteInviteIconParams,
  ServeAthleteCardMediaParams,
  DeleteAthleteCardMediaParams,
  UpdateAthleteInviteFanFollowBody,
  UpdateAthleteInviteFanFollowHeader,
  UpdateAthleteInviteFanFollowParams,
  UpdateAthleteInviteFanFollowResponse,
} from "@workspace/api-zod";
import {
  athleteCardMediaTable,
  athleteCardMediaUploadClaimsTable,
  athleteInviteFanRateLimitsTable,
  athleteInviteFansTable,
  athleteInvitePhotoUploadClaimsTable,
  athleteInvitesTable,
  db,
} from "@workspace/db";
import { hasActivePaidEntitlement, isAccountActive } from "../lib/accountLifecycle";
import { athletePhotoRevision } from "../lib/athletePhotoRevision";
import { ObjectNotFoundError, ObjectStorageService } from "../lib/objectStorage";
import { parseHttpByteRange } from "../lib/httpByteRange";
import { getOptionalClerkUserId, getRequiredClerkUserId, requireAuth } from "../middlewares/requireAuth";
import { notifyAthleteInviteFans } from "../lib/athleteInviteFanNotifications";
import { getWebPushConfig, isAllowedPushEndpoint } from "../lib/webPush";
import { summarizeFanBase } from "../lib/athleteInviteFanBase";

const router: IRouter = Router();
const storage = new ObjectStorageService();
const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_VIDEO_SIZE = 35 * 1024 * 1024;
const MAX_VIDEO_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_MEDIA_VIDEO_DURATION_MS = 60_000;
const MEDIA_UPLOAD_CLAIM_LIFETIME_MS = 15 * 60 * 1000;
const FREE_MEDIA_PHOTO_LIMIT = 3;
const PAID_MEDIA_PHOTO_LIMIT = 10;
const ALLOWED_MEDIA_VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);
const FOLLOW_RATE_WINDOW_MS = 60 * 60 * 1000;
const FOLLOW_RATE_LIMIT = 10;
const BASE_PATH_RE = /^\/?(?:[A-Za-z0-9_-]+\/?)*$/;

async function findActiveInvite(token: string) {
  const [invite] = await db.select().from(athleteInvitesTable)
    .where(eq(athleteInvitesTable.publicToken, token)).limit(1);
  if (!invite || invite.paused
    || !(await isAccountActive(invite.ownerClerkUserId))) return null;
  return invite;
}

type AthleteCardMediaRow = typeof athleteCardMediaTable.$inferSelect;

function athleteCardMediaResponse(inviteToken: string, media: AthleteCardMediaRow) {
  return {
    id: media.id,
    mediaType: media.mediaType as "photo" | "video",
    mediaUrl: `/api/athlete-invites/${encodeURIComponent(inviteToken)}/media/${media.id}`,
    contentType: media.contentType,
    durationMs: media.durationMs,
    createdAt: media.createdAt,
  };
}

function followTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function safeBasePath(value: unknown) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > 200 || !BASE_PATH_RE.test(value)) return null;
  const normalized = `/${value.split("/").filter(Boolean).join("/")}`;
  return normalized === "/" ? "" : normalized;
}

async function isFollowTokenValid(req: Request) {
  const inviteToken = Array.isArray(req.params.inviteToken) ? req.params.inviteToken[0] : req.params.inviteToken;
  const followToken = req.get("X-Fan-Follow-Token") ?? "";
  if (typeof inviteToken !== "string" || !/^[A-Za-z0-9_-]{24,80}$/.test(inviteToken)
    || !/^[A-Za-z0-9_-]{40,100}$/.test(followToken)) return null;
  const [invite] = await db.select().from(athleteInvitesTable)
    .where(eq(athleteInvitesTable.publicToken, inviteToken)).limit(1);
  if (!invite) return null;
  const [follow] = await db.select().from(athleteInviteFansTable).where(and(
    eq(athleteInviteFansTable.inviteId, invite.id),
    eq(athleteInviteFansTable.followTokenHash, followTokenHash(followToken)),
  )).limit(1);
  if (!follow) return null;
  const active = !invite.paused
    && await isAccountActive(invite.ownerClerkUserId);
  return { invite, follow, active };
}

async function requestRateLimited(req: Request, ownerClerkUserId: string) {
  const source = req.ip || req.socket.remoteAddress || "unknown";
  const rateKey = createHash("sha256")
    .update(`${process.env.SESSION_SECRET ?? "pixl-athlete-invite-follow"}:${source}`)
    .digest("hex");
  const now = new Date();
  const windowStart = new Date(now.getTime() - FOLLOW_RATE_WINDOW_MS);
  await db.delete(athleteInviteFanRateLimitsTable)
    .where(lte(athleteInviteFanRateLimitsTable.windowStartedAt, new Date(now.getTime() - 24 * FOLLOW_RATE_WINDOW_MS)));
  const [row] = await db.insert(athleteInviteFanRateLimitsTable).values({
    rateKey,
    ownerClerkUserId,
    windowStartedAt: now,
    attempts: 1,
  }).onConflictDoUpdate({
    target: athleteInviteFanRateLimitsTable.rateKey,
    set: {
      ownerClerkUserId,
      attempts: sql`case when ${athleteInviteFanRateLimitsTable.windowStartedAt} <= ${windowStart} then 1 else ${athleteInviteFanRateLimitsTable.attempts} + 1 end`,
      windowStartedAt: sql`case when ${athleteInviteFanRateLimitsTable.windowStartedAt} <= ${windowStart} then ${now} else ${athleteInviteFanRateLimitsTable.windowStartedAt} end`,
    },
  }).returning({ attempts: athleteInviteFanRateLimitsTable.attempts });
  return (row?.attempts ?? FOLLOW_RATE_LIMIT + 1) > FOLLOW_RATE_LIMIT;
}

router.post(
  "/athlete-invites/:inviteToken/photo/upload-url",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = RequestAthleteInvitePhotoUploadUrlParams.safeParse(req.params);
    const parsed = RequestAthleteInvitePhotoUploadUrlBody.safeParse(req.body);
    if (!params.success || !parsed.success || !ALLOWED_PHOTO_TYPES.has(parsed.data.contentType)
      || parsed.data.size > MAX_PHOTO_SIZE) {
      res.status(400).json({ error: "Choose a JPG, PNG, or WebP photo up to 5 MB." });
      return;
    }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select().from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).json({ error: "Athlete invite not found." }); return; }
    try {
      const uploadUrl = await storage.getObjectEntityUploadURL(parsed.data.contentType);
      const objectPath = storage.normalizeObjectEntityPath(uploadUrl);
      await db.insert(athleteInvitePhotoUploadClaimsTable).values({
        inviteId: invite.id,
        ownerClerkUserId,
        objectPath,
        contentType: parsed.data.contentType,
        size: parsed.data.size,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      });
      res.json(RequestAthleteInvitePhotoUploadUrlResponse.parse({ uploadUrl, objectPath }));
    } catch (error) {
      req.log.error({ err: error }, "Unable to prepare athlete page photo upload");
      res.status(500).json({ error: "Unable to prepare photo upload." });
    }
  },
);

router.put(
  "/athlete-invites/:inviteToken/photo",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = ConfirmAthleteInvitePhotoParams.safeParse(req.params);
    const parsed = ConfirmAthleteInvitePhotoBody.safeParse(req.body);
    if (!params.success || !parsed.success || !parsed.data.objectPath.startsWith("/objects/")) {
      res.status(400).json({ error: "Invalid photo upload." });
      return;
    }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select().from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).json({ error: "Athlete invite not found." }); return; }
    const isCutout = parsed.data.mediaRole === "cutout";
    if (isCutout && (!invite.photoObjectPath || parsed.data.sourcePhotoRevision !== athletePhotoRevision(invite.photoObjectPath))) {
      res.status(409).json({ error: "The original photo changed. Retry background removal with the current photo." });
      return;
    }
    let sanitizedPath: string | null = null;
    let photoPublished = false;
    try {
      const now = new Date();
      const [claim] = await db.delete(athleteInvitePhotoUploadClaimsTable).where(and(
        eq(athleteInvitePhotoUploadClaimsTable.inviteId, invite.id),
        eq(athleteInvitePhotoUploadClaimsTable.ownerClerkUserId, ownerClerkUserId),
        eq(athleteInvitePhotoUploadClaimsTable.objectPath, parsed.data.objectPath),
        gt(athleteInvitePhotoUploadClaimsTable.expiresAt, now),
      )).returning();
      if (!claim) { res.status(400).json({ error: "Photo upload expired. Choose the photo again." }); return; }
      const metadata = await storage.getObjectEntityMetadata(claim.objectPath);
      if (!ALLOWED_PHOTO_TYPES.has(metadata.contentType)) {
        await storage.deleteObjectEntity(claim.objectPath);
        res.status(400).json({ error: "Choose a JPG, PNG, or WebP photo." });
        return;
      }
      if (metadata.size > MAX_PHOTO_SIZE) {
        await storage.deleteObjectEntity(claim.objectPath);
        res.status(413).json({ error: "Photo must be 5 MB or smaller." });
        return;
      }
      await storage.trySetObjectEntityAclPolicy(claim.objectPath, {
        owner: ownerClerkUserId,
        visibility: "private",
      });
      const uploaded = await storage.getObjectEntityFile(claim.objectPath);
      const [originalBytes] = await uploaded.download();
      const sanitized = await sanitizeAthleteInvitePhoto(originalBytes, metadata.contentType, isCutout);
      sanitizedPath = await storage.savePrivateObjectEntity(
        sanitized.contents,
        sanitized.contentType,
        ownerClerkUserId,
      );
      const [updated] = await db.update(athleteInvitesTable).set({
        ...(isCutout ? { cutoutObjectPath: sanitizedPath } : { photoObjectPath: sanitizedPath, cutoutObjectPath: null }),
        updatedAt: new Date(),
      }).where(and(
        eq(athleteInvitesTable.id, invite.id),
        eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
        ...(isCutout && invite.photoObjectPath ? [eq(athleteInvitesTable.photoObjectPath, invite.photoObjectPath)] : []),
      )).returning({ publicToken: athleteInvitesTable.publicToken, updatedAt: athleteInvitesTable.updatedAt });
      if (!updated) {
        await storage.deleteObjectEntity(sanitizedPath);
        res.status(409).json({ error: "The original photo changed. Retry with the current photo." });
        return;
      }
      photoPublished = true;
      for (const oldPath of [isCutout ? null : invite.photoObjectPath, invite.cutoutObjectPath, claim.objectPath]) {
        if (!oldPath || oldPath === sanitizedPath) continue;
        try { await storage.deleteObjectEntity(oldPath); } catch (error) {
          if (!(error instanceof ObjectNotFoundError)) req.log.warn({ err: error }, "Unable to remove replaced athlete photo");
        }
      }
      res.json(ConfirmAthleteInvitePhotoResponse.parse({
        photoUrl: `/api/athlete-invites/${updated.publicToken}/photo/image?${isCutout ? "role=cutout&" : ""}v=${athletePhotoRevision(sanitizedPath)}`,
        photoRevision: athletePhotoRevision(isCutout ? invite.photoObjectPath : sanitizedPath),
      }));
    } catch (error) {
      if (error instanceof InvalidAthleteInvitePhotoError) {
        try { await storage.deleteObjectEntity(parsed.data.objectPath); } catch { /* Upload may already be unavailable. */ }
        res.status(400).json({ error: error.message });
        return;
      }
      try { await storage.deleteObjectEntity(parsed.data.objectPath); } catch { /* Upload may already be unavailable. */ }
      if (sanitizedPath && !photoPublished) {
        try { await storage.deleteObjectEntity(sanitizedPath); } catch { /* Unpublished derivative may already be gone. */ }
      }
      req.log.error({ err: error }, "Unable to confirm athlete page photo");
      res.status(500).json({ error: "Unable to save photo." });
    }
  },
);

router.delete(
  "/athlete-invites/:inviteToken/photo",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = RemoveAthleteInvitePhotoParams.safeParse(req.params);
    if (!params.success) { res.status(404).end(); return; }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select().from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).end(); return; }
    await db.update(athleteInvitesTable).set({ photoObjectPath: null, cutoutObjectPath: null, updatedAt: new Date() })
      .where(eq(athleteInvitesTable.id, invite.id));
    for (const objectPath of [invite.photoObjectPath, invite.cutoutObjectPath]) {
      if (!objectPath) continue;
      try { await storage.deleteObjectEntity(objectPath); } catch (error) {
        if (!(error instanceof ObjectNotFoundError)) req.log.warn({ err: error }, "Unable to remove athlete page photo");
      }
    }
    res.status(204).end();
  },
);

router.get(
  "/athlete-invites/:inviteToken/photo/image",
  async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    const params = ServeAthleteInvitePhotoParams.safeParse(req.params);
    if (!params.success) { res.status(404).end(); return; }
    const [invite] = await db.select().from(athleteInvitesTable)
      .where(eq(athleteInvitesTable.publicToken, params.data.inviteToken)).limit(1);
    const isOwner = Boolean(invite && getOptionalClerkUserId(req) === invite.ownerClerkUserId);
    const active = invite && !invite.paused
      && await isAccountActive(invite.ownerClerkUserId);
    const isCutout = req.query.role === "cutout";
    const objectPath = isCutout ? invite?.cutoutObjectPath : invite?.photoObjectPath;
    const requestedRevision = req.query.v;
    const currentRevision = objectPath ? athletePhotoRevision(objectPath) : null;
    const legacyRevision = invite?.updatedAt.getTime().toString();
    if (!objectPath || (!active && !isOwner)
      || typeof requestedRevision !== "string"
      || (requestedRevision !== currentRevision && requestedRevision !== legacyRevision)) {
      res.status(404).end();
      return;
    }
    try {
      const [contents] = await (await storage.getObjectEntityFile(objectPath)).download();
      res.type("image/webp").send(contents);
    } catch (error) {
      if (error instanceof ObjectNotFoundError) { res.status(404).end(); return; }
      req.log.error({ err: error }, "Unable to serve athlete page photo");
      res.status(500).end();
    }
  },
);

router.post(
  "/athlete-invites/:inviteToken/media/upload-url",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = RequestAthleteCardMediaUploadUrlParams.safeParse(req.params);
    const parsed = RequestAthleteCardMediaUploadUrlBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Choose a valid photo or video for HYPE Card Media." });
      return;
    }
    const input = parsed.data;
    const validPhoto = input.mediaType === "photo"
      && ALLOWED_PHOTO_TYPES.has(input.contentType)
      && input.size <= MAX_PHOTO_SIZE
      && input.durationMs === undefined;
    const validVideo = input.mediaType === "video"
      && ALLOWED_MEDIA_VIDEO_TYPES.has(input.contentType)
      && input.size <= MAX_VIDEO_SIZE
      && typeof input.durationMs === "number"
      && input.durationMs > 0
      && input.durationMs <= MAX_MEDIA_VIDEO_DURATION_MS;
    if (!validPhoto && !validVideo) {
      res.status(400).json({
        error: input.mediaType === "photo"
          ? "Choose a JPG, PNG, or WebP photo up to 5 MB."
          : "Choose an MP4 or WebM video up to 60 seconds and 35 MB.",
      });
      return;
    }

    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select().from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).json({ error: "Athlete invite not found." }); return; }

    const paid = await hasActivePaidEntitlement(ownerClerkUserId);
    if (validVideo && !paid) {
      res.status(403).json({ error: "A paid plan is required to add a video to HYPE Card Media." });
      return;
    }
    const photoLimit = paid ? PAID_MEDIA_PHOTO_LIMIT : FREE_MEDIA_PHOTO_LIMIT;
    try {
      const outcome = await db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          select id from athlete_invites
          where id = ${invite.id} and owner_clerk_user_id = ${ownerClerkUserId}
          for update
        `);
        if (!locked.rows.length) return { kind: "not-found" as const };

        const now = new Date();
        if (validPhoto) {
          const [stored] = await tx.select({ value: count() }).from(athleteCardMediaTable).where(and(
            eq(athleteCardMediaTable.inviteId, invite.id),
            eq(athleteCardMediaTable.mediaType, "photo"),
          ));
          const [pending] = await tx.select({ value: count() }).from(athleteCardMediaUploadClaimsTable).where(and(
            eq(athleteCardMediaUploadClaimsTable.inviteId, invite.id),
            eq(athleteCardMediaUploadClaimsTable.mediaType, "photo"),
            gt(athleteCardMediaUploadClaimsTable.expiresAt, now),
          ));
          if (Number(stored?.value ?? 0) + Number(pending?.value ?? 0) >= photoLimit) {
            return { kind: "limit" as const };
          }
        } else {
          const [pendingVideo] = await tx.select({ value: count() }).from(athleteCardMediaUploadClaimsTable).where(and(
            eq(athleteCardMediaUploadClaimsTable.inviteId, invite.id),
            eq(athleteCardMediaUploadClaimsTable.mediaType, "video"),
            gt(athleteCardMediaUploadClaimsTable.expiresAt, now),
          ));
          if (Number(pendingVideo?.value ?? 0) > 0) return { kind: "upload-pending" as const };
        }

        const uploadUrl = await storage.getObjectEntityUploadURL(input.contentType);
        const objectPath = storage.normalizeObjectEntityPath(uploadUrl);
        const [claim] = await tx.insert(athleteCardMediaUploadClaimsTable).values({
          inviteId: invite.id,
          ownerClerkUserId,
          mediaType: input.mediaType,
          objectPath,
          contentType: input.contentType,
          size: input.size,
          durationMs: input.durationMs ?? null,
          expiresAt: new Date(now.getTime() + MEDIA_UPLOAD_CLAIM_LIFETIME_MS),
        }).returning({ id: athleteCardMediaUploadClaimsTable.id });
        return { kind: "ok" as const, uploadUrl, uploadClaimId: claim!.id };
      });

      if (outcome.kind === "not-found") {
        res.status(404).json({ error: "Athlete invite not found." });
        return;
      }
      if (outcome.kind === "limit") {
        res.status(409).json({ error: `This HYPE Card has reached its ${photoLimit}-photo limit.` });
        return;
      }
      if (outcome.kind === "upload-pending") {
        res.status(409).json({ error: "A video upload is already in progress. Try again when it finishes." });
        return;
      }
      res.json(RequestAthleteCardMediaUploadUrlResponse.parse({
        uploadUrl: outcome.uploadUrl,
        uploadClaimId: outcome.uploadClaimId,
      }));
    } catch (error) {
      req.log.error({ err: error }, "Unable to prepare HYPE Card Media upload");
      res.status(500).json({ error: "Unable to prepare the media upload." });
    }
  },
);

router.put(
  "/athlete-invites/:inviteToken/media",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = ConfirmAthleteCardMediaParams.safeParse(req.params);
    const parsed = ConfirmAthleteCardMediaBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Invalid HYPE Card Media upload." });
      return;
    }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select().from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).json({ error: "Athlete invite not found." }); return; }

    const [claim] = await db.transaction(async (tx) => tx.delete(athleteCardMediaUploadClaimsTable).where(and(
      eq(athleteCardMediaUploadClaimsTable.id, parsed.data.uploadClaimId),
      eq(athleteCardMediaUploadClaimsTable.inviteId, invite.id),
      eq(athleteCardMediaUploadClaimsTable.ownerClerkUserId, ownerClerkUserId),
      gt(athleteCardMediaUploadClaimsTable.expiresAt, new Date()),
    )).returning());
    if (!claim) {
      res.status(400).json({ error: "This upload expired. Choose the media again." });
      return;
    }

    let storedPath: string | null = null;
    let published = false;
    try {
      const metadata = await storage.getObjectEntityMetadata(claim.objectPath);
      const photo = claim.mediaType === "photo";
      if (metadata.contentType !== claim.contentType
        || (photo && (!ALLOWED_PHOTO_TYPES.has(metadata.contentType) || metadata.size > MAX_PHOTO_SIZE))
        || (!photo && (!ALLOWED_MEDIA_VIDEO_TYPES.has(metadata.contentType)
          || metadata.size > MAX_VIDEO_SIZE
          || !claim.durationMs
          || claim.durationMs > MAX_MEDIA_VIDEO_DURATION_MS))) {
        throw new InvalidAthleteInvitePhotoError(photo
          ? "Choose a JPG, PNG, or WebP photo up to 5 MB."
          : "Choose an MP4 or WebM video up to 60 seconds and 35 MB.");
      }
      await storage.trySetObjectEntityAclPolicy(claim.objectPath, {
        owner: ownerClerkUserId,
        visibility: "private",
      });

      let contentType = metadata.contentType;
      let size = metadata.size;
      if (photo) {
        const [original] = await (await storage.getObjectEntityFile(claim.objectPath)).download();
        const sanitized = await sanitizeAthleteInvitePhoto(original, metadata.contentType);
        storedPath = await storage.savePrivateObjectEntity(sanitized.contents, sanitized.contentType, ownerClerkUserId);
        contentType = sanitized.contentType;
        size = sanitized.contents.length;
      } else {
        storedPath = claim.objectPath;
      }

      const paid = await hasActivePaidEntitlement(ownerClerkUserId);
      if (!photo && !paid) {
        try { await storage.deleteObjectEntity(claim.objectPath); } catch { /* The temporary upload may already be gone. */ }
        res.status(403).json({ error: "A paid plan is required to add a video to HYPE Card Media." });
        return;
      }

      const photoLimit = paid ? PAID_MEDIA_PHOTO_LIMIT : FREE_MEDIA_PHOTO_LIMIT;
      const outcome = await db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          select id from athlete_invites
          where id = ${invite.id} and owner_clerk_user_id = ${ownerClerkUserId}
          for update
        `);
        if (!locked.rows.length) return { kind: "not-found" as const };

        if (photo) {
          const [stored] = await tx.select({ value: count() }).from(athleteCardMediaTable).where(and(
            eq(athleteCardMediaTable.inviteId, invite.id),
            eq(athleteCardMediaTable.mediaType, "photo"),
          ));
          if (Number(stored?.value ?? 0) >= photoLimit) return { kind: "limit" as const };
        }

        const replaced = !photo
          ? await tx.delete(athleteCardMediaTable).where(and(
            eq(athleteCardMediaTable.inviteId, invite.id),
            eq(athleteCardMediaTable.mediaType, "video"),
          )).returning({ objectPath: athleteCardMediaTable.objectPath })
          : [];
        const [media] = await tx.insert(athleteCardMediaTable).values({
          inviteId: invite.id,
          ownerClerkUserId,
          mediaType: claim.mediaType,
          objectPath: storedPath!,
          contentType,
          size,
          durationMs: photo ? null : claim.durationMs,
        }).returning();
        await tx.update(athleteInvitesTable).set({ updatedAt: new Date() }).where(eq(athleteInvitesTable.id, invite.id));
        return { kind: "ok" as const, media: media!, replaced };
      });

      if (outcome.kind !== "ok") {
        if (storedPath && storedPath !== claim.objectPath) {
          try { await storage.deleteObjectEntity(storedPath); } catch { /* Unpublished derivative may already be gone. */ }
        }
        try { await storage.deleteObjectEntity(claim.objectPath); } catch { /* The temporary upload may already be gone. */ }
        if (outcome.kind === "limit") {
          res.status(409).json({ error: `This HYPE Card has reached its ${photoLimit}-photo limit.` });
        } else {
          res.status(404).json({ error: "Athlete invite not found." });
        }
        return;
      }
      published = true;
      const oldPaths = outcome.replaced.map((media) => media.objectPath);
      if (photo) oldPaths.push(claim.objectPath);
      for (const oldPath of oldPaths) {
        try { await storage.deleteObjectEntity(oldPath); } catch (error) {
          if (!(error instanceof ObjectNotFoundError)) req.log.warn({ err: error }, "Unable to remove replaced HYPE Card Media");
        }
      }
      res.json(ConfirmAthleteCardMediaResponse.parse(athleteCardMediaResponse(invite.publicToken, outcome.media)));
    } catch (error) {
      if (error instanceof InvalidAthleteInvitePhotoError) {
        try { await storage.deleteObjectEntity(claim.objectPath); } catch { /* The invalid upload may already be gone. */ }
        res.status(400).json({ error: error.message });
        return;
      }
      if (!published) {
        for (const objectPath of new Set([storedPath, claim.objectPath].filter((path): path is string => Boolean(path)))) {
          try { await storage.deleteObjectEntity(objectPath); } catch { /* An unpublished object may already be gone. */ }
        }
      }
      req.log.error({ err: error }, "Unable to confirm HYPE Card Media upload");
      res.status(500).json({ error: "Unable to save HYPE Card Media." });
    }
  },
);

router.delete(
  "/athlete-invites/:inviteToken/media/upload-claims/:uploadClaimId",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = CancelAthleteCardMediaUploadParams.safeParse(req.params);
    if (!params.success) { res.status(404).end(); return; }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select({ id: athleteInvitesTable.id }).from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).end(); return; }
    const [claim] = await db.delete(athleteCardMediaUploadClaimsTable).where(and(
      eq(athleteCardMediaUploadClaimsTable.id, params.data.uploadClaimId),
      eq(athleteCardMediaUploadClaimsTable.inviteId, invite.id),
      eq(athleteCardMediaUploadClaimsTable.ownerClerkUserId, ownerClerkUserId),
    )).returning({ objectPath: athleteCardMediaUploadClaimsTable.objectPath });
    if (!claim) { res.status(404).end(); return; }
    try { await storage.deleteObjectEntity(claim.objectPath); } catch (error) {
      if (!(error instanceof ObjectNotFoundError)) req.log.warn({ err: error }, "Unable to remove cancelled HYPE Card Media upload");
    }
    res.status(204).send();
  },
);

router.delete(
  "/athlete-invites/:inviteToken/media/:mediaId",
  requireAuth,
  async (req, res): Promise<void> => {
    const params = DeleteAthleteCardMediaParams.safeParse(req.params);
    if (!params.success) { res.status(404).end(); return; }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select({ id: athleteInvitesTable.id }).from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite) { res.status(404).end(); return; }
    const [removed] = await db.transaction(async (tx) => {
      const [media] = await tx.delete(athleteCardMediaTable).where(and(
        eq(athleteCardMediaTable.id, params.data.mediaId),
        eq(athleteCardMediaTable.inviteId, invite.id),
        eq(athleteCardMediaTable.ownerClerkUserId, ownerClerkUserId),
      )).returning();
      if (media) {
        await tx.update(athleteInvitesTable).set({ updatedAt: new Date() }).where(eq(athleteInvitesTable.id, invite.id));
      }
      return media ? [media] : [];
    });
    if (!removed) { res.status(404).end(); return; }
    try { await storage.deleteObjectEntity(removed.objectPath); } catch (error) {
      if (!(error instanceof ObjectNotFoundError)) req.log.warn({ err: error }, "Unable to remove HYPE Card Media object");
    }
    res.status(204).send();
  },
);

router.get(
  "/athlete-invites/:inviteToken/media/:mediaId",
  async (req, res): Promise<void> => {
    const params = ServeAthleteCardMediaParams.safeParse(req.params);
    if (!params.success) { res.status(404).end(); return; }
    const [invite] = await db.select().from(athleteInvitesTable)
      .where(eq(athleteInvitesTable.publicToken, params.data.inviteToken)).limit(1);
    const isOwner = Boolean(invite && getOptionalClerkUserId(req) === invite.ownerClerkUserId);
    const active = invite && invite.showHypeCard && !invite.paused
      && await isAccountActive(invite.ownerClerkUserId);
    if (!invite || (!isOwner && !active)) { res.status(404).end(); return; }
    const [media] = await db.select().from(athleteCardMediaTable).where(and(
      eq(athleteCardMediaTable.id, params.data.mediaId),
      eq(athleteCardMediaTable.inviteId, invite.id),
    )).limit(1);
    if (!media) { res.status(404).end(); return; }
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Content-Disposition", "inline");
    try {
      const file = await storage.getObjectEntityFile(media.objectPath);
      if (media.mediaType === "video") {
        const [metadata] = await file.getMetadata();
        const size = Number(metadata.size);
        if (!Number.isSafeInteger(size) || size < 1) throw new Error("HYPE Card video size is unavailable");
        const rangeHeader = req.get("range");
        const range = rangeHeader ? parseHttpByteRange(rangeHeader, size, MAX_VIDEO_RESPONSE_BYTES) : null;
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Type", media.contentType);
        if (rangeHeader && !range) {
          res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
          return;
        }
        if (range) {
          res.status(206).setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
        }
        res.setHeader("Content-Length", String(range ? range.end - range.start + 1 : size));
        const stream = file.createReadStream(range ?? undefined);
        stream.on("error", (error) => {
          req.log.error({ err: error }, "Unable to stream HYPE Card Media video");
          if (res.headersSent) res.destroy(error);
          else res.status(500).end();
        });
        res.on("close", () => stream.destroy());
        stream.pipe(res);
        return;
      }
      const [contents] = await file.download();
      res.type(media.contentType).send(contents);
    } catch (error) {
      if (error instanceof ObjectNotFoundError) { res.status(404).end(); return; }
      req.log.error({ err: error }, "Unable to serve HYPE Card Media");
      res.status(500).end();
    }
  },
);

router.get(
  "/athlete-invites/:inviteToken/icon/:size.png",
  async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    const params = ServeAthleteInviteIconParams.safeParse({ ...req.params, size: Number(req.params.size) });
    if (!params.success || (params.data.size !== 192 && params.data.size !== 512)) {
      res.status(404).end();
      return;
    }
    const invite = await findActiveInvite(params.data.inviteToken);
    if (!invite) { res.status(404).end(); return; }
    try {
      const photo = invite.photoObjectPath
        ? (await storage.getObjectEntityFile(invite.photoObjectPath)).download().then(([contents]) => contents)
        : Promise.resolve(null);
      res.type("png").send(await createAthleteInviteIcon(await photo, params.data.size));
    } catch (error) {
      if (error instanceof ObjectNotFoundError) { res.status(404).end(); return; }
      req.log.error({ err: error }, "Unable to build athlete page install icon");
      res.status(500).end();
    }
  },
);

router.get(
  "/athlete-invites/:inviteToken/manifest.webmanifest",
  async (req, res): Promise<void> => {
    const params = GetAthleteInviteManifestParams.safeParse(req.params);
    const basePath = safeBasePath(req.query.basePath);
    if (!params.success || basePath === null) {
      res.status(400).json({ error: "Invalid athlete manifest path." });
      return;
    }
    const invite = await findActiveInvite(params.data.inviteToken);
    if (!invite) { res.status(404).json({ error: "Athlete invite not found." }); return; }
    const fanUrl = `${basePath}/fan/${invite.publicToken}`;
    res.type("application/manifest+json")
      .setHeader("Cache-Control", "public, max-age=60")
      .json(GetAthleteInviteManifestResponse.parse({
        id: fanUrl,
        name: `${invite.athleteName} · ${invite.teamName}`,
        short_name: invite.athleteName.slice(0, 20),
        start_url: fanUrl,
        scope: basePath ? `${basePath}/` : "/",
        display: "standalone",
        icons: [
          { src: `${basePath}/api/athlete-invites/${invite.publicToken}/icon/192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
          { src: `${basePath}/api/athlete-invites/${invite.publicToken}/icon/512.png`, sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      }));
  },
);

router.post(
  "/athlete-invites/:inviteToken/follows",
  async (req, res): Promise<void> => {
    const params = CreateAthleteInviteFanFollowParams.safeParse(req.params);
    const parsed = CreateAthleteInviteFanFollowBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Choose a valid follow." });
      return;
    }
    const hasPushDetails = parsed.data.endpoint !== undefined || parsed.data.keys !== undefined;
    const hasAlerts = Boolean(parsed.data.liveAlerts || parsed.data.eventAlerts || parsed.data.preEventAlerts);
    if (hasPushDetails !== hasAlerts || (hasPushDetails && (!parsed.data.endpoint || !parsed.data.keys))) {
      res.status(400).json({ error: "Choose a browser subscription when enabling alerts." });
      return;
    }
    let endpoint: string | null = null;
    if (hasPushDetails) {
      if (!getWebPushConfig().available) {
        res.status(503).json({ error: "Push notifications are not configured on this server." });
        return;
      }
      try {
        const parsedEndpoint = new URL(parsed.data.endpoint!);
        if (!isAllowedPushEndpoint(parsedEndpoint.toString())) {
          res.status(400).json({ error: "Push endpoint must belong to a supported browser push service." });
          return;
        }
        endpoint = parsedEndpoint.toString();
      } catch {
        res.status(400).json({ error: "Invalid push endpoint." });
        return;
      }
    }
    const invite = await findActiveInvite(params.data.inviteToken);
    if (!invite) { res.status(404).json({ error: "Athlete invite not found." }); return; }
    if (await requestRateLimited(req, invite.ownerClerkUserId)) {
      res.status(429).json({ error: "Too many follow attempts. Try again later." });
      return;
    }
    const token = parsed.data.followToken ?? randomBytes(32).toString("base64url");
    const tokenHash = followTokenHash(token);
    try {
      const [existingToken] = await db.select().from(athleteInviteFansTable).where(
        eq(athleteInviteFansTable.followTokenHash, tokenHash),
      ).limit(1);
      if (existingToken) {
        if (existingToken.inviteId !== invite.id) {
          res.status(409).json({ error: "This follow token is already in use." });
          return;
        }
        res.json(CreateAthleteInviteFanFollowResponse.parse({
          followToken: token,
          liveAlerts: existingToken.liveAlerts,
          eventAlerts: existingToken.eventAlerts,
          preEventAlerts: existingToken.preEventAlerts,
          active: true,
          displayName: existingToken.displayName,
        }));
        return;
      }
      const [follow] = await db.insert(athleteInviteFansTable).values({
        inviteId: invite.id,
        endpoint,
        p256dh: parsed.data.keys?.p256dh ?? null,
        auth: parsed.data.keys?.auth ?? null,
        followTokenHash: tokenHash,
        displayName: parsed.data.displayName?.trim() || null,
        liveAlerts: parsed.data.liveAlerts,
        eventAlerts: parsed.data.eventAlerts,
        preEventAlerts: parsed.data.preEventAlerts ?? false,
      }).onConflictDoNothing().returning();
      if (!follow) {
        const [retry] = await db.select().from(athleteInviteFansTable).where(and(
          eq(athleteInviteFansTable.inviteId, invite.id),
          eq(athleteInviteFansTable.followTokenHash, tokenHash),
        )).limit(1);
        if (retry) {
          res.json(CreateAthleteInviteFanFollowResponse.parse({
            followToken: token,
            liveAlerts: retry.liveAlerts,
            eventAlerts: retry.eventAlerts,
            preEventAlerts: retry.preEventAlerts,
            active: true,
            displayName: retry.displayName,
          }));
          return;
        }
        res.status(409).json({ error: "This browser subscription is already following an invite." });
        return;
      }
      res.status(201).json(CreateAthleteInviteFanFollowResponse.parse({
        followToken: token,
        liveAlerts: follow.liveAlerts,
        eventAlerts: follow.eventAlerts,
        preEventAlerts: follow.preEventAlerts,
        active: true,
        displayName: follow.displayName,
      }));
    } catch (error) {
      req.log.error({ err: error }, "Unable to create athlete invite fan follow");
      res.status(500).json({ error: "Unable to create follow." });
    }
  },
);

router.get(
  "/athlete-invites/:inviteToken/fan-base",
  requireAuth,
  async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const params = GetAthleteInviteFanBaseParams.safeParse(req.params);
    if (!params.success) { res.status(404).json({ error: "Fan Base not found." }); return; }
    const ownerClerkUserId = getRequiredClerkUserId(res);
    const [invite] = await db.select({ id: athleteInvitesTable.id }).from(athleteInvitesTable).where(and(
      eq(athleteInvitesTable.publicToken, params.data.inviteToken),
      eq(athleteInvitesTable.ownerClerkUserId, ownerClerkUserId),
    )).limit(1);
    if (!invite || !(await isAccountActive(ownerClerkUserId))) {
      res.status(404).json({ error: "Fan Base not found." });
      return;
    }
    const follows = await db.select({ displayName: athleteInviteFansTable.displayName })
      .from(athleteInviteFansTable)
      .where(eq(athleteInviteFansTable.inviteId, invite.id));
    res.json(GetAthleteInviteFanBaseResponse.parse(summarizeFanBase(follows)));
  },
);

router.get(
  "/athlete-invites/:inviteToken/follows/me",
  async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const params = GetAthleteInviteFanFollowParams.safeParse(req.params);
    const header = GetAthleteInviteFanFollowHeader.safeParse({ "X-Fan-Follow-Token": req.get("X-Fan-Follow-Token") });
    if (!params.success || !header.success) { res.status(404).json({ error: "Follow not found." }); return; }
    const record = await isFollowTokenValid(req);
    if (!record) { res.status(404).json({ error: "Follow not found." }); return; }
    res.json(GetAthleteInviteFanFollowResponse.parse({
      liveAlerts: record.follow.liveAlerts,
      eventAlerts: record.follow.eventAlerts,
      preEventAlerts: record.follow.preEventAlerts,
      active: record.active,
      displayName: record.follow.displayName,
    }));
  },
);

router.patch(
  "/athlete-invites/:inviteToken/follows/me",
  async (req, res): Promise<void> => {
    const params = UpdateAthleteInviteFanFollowParams.safeParse(req.params);
    const header = UpdateAthleteInviteFanFollowHeader.safeParse({ "X-Fan-Follow-Token": req.get("X-Fan-Follow-Token") });
    const parsed = UpdateAthleteInviteFanFollowBody.safeParse(req.body);
    if (!params.success || !header.success || !parsed.success) {
      res.status(400).json({ error: "Check your follow settings." });
      return;
    }
    const record = await isFollowTokenValid(req);
    if (!record) { res.status(404).json({ error: "Follow not found." }); return; }
    const liveAlerts = parsed.data.liveAlerts ?? record.follow.liveAlerts;
    const eventAlerts = parsed.data.eventAlerts ?? record.follow.eventAlerts;
    const preEventAlerts = parsed.data.preEventAlerts ?? record.follow.preEventAlerts;
    const hasAlerts = liveAlerts || eventAlerts || preEventAlerts;
    let pushFields: { endpoint?: string | null; p256dh?: string | null; auth?: string | null } = {};
    if (!hasAlerts) {
      pushFields = { endpoint: null, p256dh: null, auth: null };
    } else if (parsed.data.pushSubscription) {
      if (!getWebPushConfig().available) {
        res.status(503).json({ error: "Push notifications are not configured on this server." });
        return;
      }
      let pushEndpoint: URL;
      try {
        pushEndpoint = new URL(parsed.data.pushSubscription.endpoint);
      } catch {
        res.status(400).json({ error: "Invalid push endpoint." });
        return;
      }
      if (!isAllowedPushEndpoint(pushEndpoint.toString())) {
        res.status(400).json({ error: "Push endpoint must belong to a supported browser push service." });
        return;
      }
      const [duplicate] = await db.select({ id: athleteInviteFansTable.id }).from(athleteInviteFansTable).where(and(
        eq(athleteInviteFansTable.inviteId, record.invite.id),
        eq(athleteInviteFansTable.endpoint, pushEndpoint.toString()),
      )).limit(1);
      if (duplicate && duplicate.id !== record.follow.id) {
        res.status(409).json({ error: "This device is already following this card." });
        return;
      }
      pushFields = {
        endpoint: pushEndpoint.toString(),
        p256dh: parsed.data.pushSubscription.keys.p256dh,
        auth: parsed.data.pushSubscription.keys.auth,
      };
    } else if (!record.follow.endpoint || !record.follow.p256dh || !record.follow.auth) {
      res.status(400).json({ error: "Turn on alerts from a supported browser first." });
      return;
    }
    const [updated] = await db.update(athleteInviteFansTable).set({
      ...(parsed.data.liveAlerts !== undefined ? { liveAlerts } : {}),
      ...(parsed.data.eventAlerts !== undefined ? { eventAlerts } : {}),
      ...(parsed.data.preEventAlerts !== undefined ? { preEventAlerts } : {}),
      ...pushFields,
      ...(parsed.data.displayName !== undefined
        ? { displayName: parsed.data.displayName?.trim() || null }
        : {}),
      updatedAt: new Date(),
    }).where(eq(athleteInviteFansTable.id, record.follow.id)).returning();
    if (!updated) { res.status(404).json({ error: "Follow not found." }); return; }
    res.json(UpdateAthleteInviteFanFollowResponse.parse({
      liveAlerts: updated.liveAlerts,
      eventAlerts: updated.eventAlerts,
      preEventAlerts: updated.preEventAlerts,
      active: record.active,
      displayName: updated.displayName,
    }));
  },
);

router.delete(
  "/athlete-invites/:inviteToken/follows/me",
  async (req, res): Promise<void> => {
    const params = DeleteAthleteInviteFanFollowParams.safeParse(req.params);
    const header = DeleteAthleteInviteFanFollowHeader.safeParse({ "X-Fan-Follow-Token": req.get("X-Fan-Follow-Token") });
    if (!params.success || !header.success) { res.status(404).end(); return; }
    const record = await isFollowTokenValid(req);
    if (!record) { res.status(404).end(); return; }
    await db.delete(athleteInviteFansTable).where(eq(athleteInviteFansTable.id, record.follow.id));
    res.status(204).end();
  },
);

export async function notifyStartedAthleteInviteLive(inviteId: string, shareId: string, gameId: string) {
  await notifyAthleteInviteFans(inviteId, gameId, "live", { liveShareId: shareId });
}

export default router;