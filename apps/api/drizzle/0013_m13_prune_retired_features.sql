DROP TABLE IF EXISTS "ad_fingerprint_videos" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "ad_fingerprints" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "invites" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "line_speeds" CASCADE;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN IF EXISTS "invite_id";
