import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { athleteInvitesTable } from "./athleteInvites";

export const athleteCardMediaTable = pgTable("athlete_card_media", {
  id: uuid("id").defaultRandom().primaryKey(),
  inviteId: uuid("invite_id").notNull().references(() => athleteInvitesTable.id, { onDelete: "cascade" }),
  ownerClerkUserId: text("owner_clerk_user_id").notNull(),
  mediaType: text("media_type").notNull(),
  objectPath: text("object_path").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  durationMs: integer("duration_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  objectPathUnique: uniqueIndex("athlete_card_media_object_path_unique").on(table.objectPath),
  inviteCreatedIndex: index("athlete_card_media_invite_created_index").on(table.inviteId, table.createdAt),
  inviteVideoUnique: uniqueIndex("athlete_card_media_invite_video_unique")
    .on(table.inviteId)
    .where(sql`${table.mediaType} = 'video'`),
}));

export const athleteCardMediaUploadClaimsTable = pgTable("athlete_card_media_upload_claims", {
  id: uuid("id").defaultRandom().primaryKey(),
  inviteId: uuid("invite_id").notNull().references(() => athleteInvitesTable.id, { onDelete: "cascade" }),
  ownerClerkUserId: text("owner_clerk_user_id").notNull(),
  mediaType: text("media_type").notNull(),
  objectPath: text("object_path").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  durationMs: integer("duration_ms"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  objectPathUnique: uniqueIndex("athlete_card_media_claim_object_path_unique").on(table.objectPath),
  inviteTypeExpiryIndex: index("athlete_card_media_claim_invite_type_expiry_index")
    .on(table.inviteId, table.mediaType, table.expiresAt),
  expiresAtIndex: index("athlete_card_media_claim_expires_at_index").on(table.expiresAt),
}));
