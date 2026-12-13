import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import { pool } from "@workspace/db";
import { NativeLinkError, type NativeIdentity } from "./nativeIdentity";
import { nativeSignupExternalId } from "./nativeAccountPreparation";
import { createNativeHypeCardMediaService } from "./nativeHypeCardMedia";

const owners: string[] = [];
const subjects: string[] = [];
const jpeg = () => sharp({ create: { width: 80, height: 120, channels: 3, background: "#4488cc" } })
  .jpeg().toBuffer();

async function fixture(paid = false) {
  const suffix = randomUUID().replaceAll("-", "");
  const identity: NativeIdentity = {
    issuer: "https://native-media-fixture.clerk.accounts.dev",
    subject: `user_media${suffix}`,
  };
  const owner = nativeSignupExternalId(identity);
  owners.push(owner);
  subjects.push(identity.subject);
  await pool.query(
    `INSERT INTO native_accounts(owner_id,native_issuer,native_subject,profile_metadata)
     VALUES ($1,$2,$3,$4::jsonb)`,
    [owner, identity.issuer, identity.subject, JSON.stringify({
      athleteName: "Jordan", teamName: "Tigers", sport: "soccer",
    })],
  );
  await pool.query(
    `INSERT INTO account_access (owner_clerk_user_id,role,access_mode,lifecycle_status)
     VALUES ($1,'fan','free','active')`,
    [owner],
  );
  await pool.query(
    `INSERT INTO native_account_links
     (native_issuer,native_subject,owner_clerk_user_id,account_label)
     VALUES ($1,$2,$3,'Media test')`,
    [identity.issuer, identity.subject, owner],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO athlete_invites
      (owner_clerk_user_id,public_token,athlete_name,team_name,season_name,season_ends_at,sport,timezone,
       show_hype_card,paused,show_stats,show_events)
     VALUES ($1,$2,'Jordan','Tigers','Spring 2099','2099-06-01T00:00:00Z','soccer','America/New_York',
       false,true,false,true)
     RETURNING id`,
    [owner, randomBytes(18).toString("base64url")],
  );
  const objects = new Map<string, Buffer>();
  const removed: string[] = [];
  const fakeStorage = {
    async savePrivateObjectEntity(contents: Buffer) {
      const path = `/objects/native-media-test/${randomUUID()}`;
      objects.set(path, contents);
      return path;
    },
    async trySetObjectEntityAclPolicy() {},
    async deleteObjectEntity(path: string) {
      removed.push(path);
      objects.delete(path);
    },
    async getObjectEntityFile(path: string) {
      const contents = objects.get(path);
      if (!contents) throw new Error("Missing fixture object");
      return { download: async () => [contents] };
    },
  };
  const service = createNativeHypeCardMediaService({
    storage: fakeStorage as never,
    paidEntitlement: async () => paid,
  });
  return { owner, identity, inviteId: rows[0]!.id, service, objects, removed };
}

after(async () => {
  await pool.query("DELETE FROM athlete_invites WHERE owner_clerk_user_id=ANY($1::text[])", [owners]);
  await pool.query("DELETE FROM native_account_links WHERE native_subject=ANY($1::text[])", [subjects]);
  await pool.query("DELETE FROM native_accounts WHERE owner_id=ANY($1::text[])", [owners]);
  await pool.query("DELETE FROM account_access WHERE owner_clerk_user_id=ANY($1::text[])", [owners]);
  await pool.end();
});

test("native HYPE Card Media enforces free gallery limits without changing privacy", async () => {
  const f = await fixture();
  assert.equal((await f.service.state(f.identity)).photoLimit, 3);
  for (let index = 0; index < 3; index++) {
    await f.service.save(f.identity, { mediaType: "photo", contentType: "image/jpeg" }, await jpeg());
  }
  await assert.rejects(
    f.service.save(f.identity, { mediaType: "photo", contentType: "image/jpeg" }, await jpeg()),
    (error: unknown) => error instanceof NativeLinkError && error.status === 409,
  );
  const state = await f.service.state(f.identity);
  assert.equal(state.items.length, 3);
  assert.equal(state.items.every((item) => item.mediaType === "photo"), true);
  const { rows } = await pool.query<{ show_hype_card: boolean; paused: boolean; show_stats: boolean }>(
    "SELECT show_hype_card,paused,show_stats FROM athlete_invites WHERE id=$1",
    [f.inviteId],
  );
  assert.deepEqual(rows[0], { show_hype_card: false, paused: true, show_stats: false });
});

test("native HYPE Card Media keeps one replaceable paid video clip", async () => {
  const f = await fixture(true);
  const upload = (byte: number) => Buffer.alloc(512, byte);
  const first = await f.service.save(
    f.identity,
    { mediaType: "video", contentType: "video/mp4", durationMs: 40_000 },
    upload(1),
  );
  const second = await f.service.save(
    f.identity,
    { mediaType: "video", contentType: "video/mp4", durationMs: 55_000 },
    upload(2),
  );
  const state = await f.service.state(f.identity);
  assert.equal(state.paid, true);
  assert.equal(state.photoLimit, 10);
  assert.deepEqual(state.items.map((item) => item.id), [second.id]);
  assert.equal(state.items[0]?.durationMs, 55_000);
  assert.equal(f.removed.length, 1);
  assert.equal(f.objects.size, 1);
  assert.notEqual(first.id, second.id);

  await f.service.remove(f.identity, second.id);
  const afterRemove = await f.service.state(f.identity);
  assert.equal(afterRemove.items.length, 0);
  assert.equal(f.objects.size, 0);
});

test("native HYPE Card Media rejects video for free plans and clips over 60 seconds", async () => {
  const free = await fixture(false);
  await assert.rejects(
    free.service.save(
      free.identity,
      { mediaType: "video", contentType: "video/mp4", durationMs: 30_000 },
      Buffer.alloc(256, 3),
    ),
    (error: unknown) => error instanceof NativeLinkError && error.status === 403,
  );
  const paid = await fixture(true);
  await assert.rejects(
    paid.service.save(
      paid.identity,
      { mediaType: "video", contentType: "video/mp4", durationMs: 60_001 },
      Buffer.alloc(256, 4),
    ),
    (error: unknown) => error instanceof NativeLinkError && error.status === 400,
  );
});
