ALTER TABLE "subscriptions" ADD COLUMN "seen_latest_ep" integer;--> statement-breakpoint
UPDATE "subscriptions" SET "seen_latest_ep" = "last_notified_ep";