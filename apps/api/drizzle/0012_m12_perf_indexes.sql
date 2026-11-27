DELETE FROM "episodes" a
USING "episodes" b
WHERE a."line_id" = b."line_id" AND a."sort" = b."sort" AND a."id" > b."id";--> statement-breakpoint
DROP INDEX IF EXISTS "episodes_line_sort_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "episodes_line_sort_uq" ON "episodes" USING btree ("line_id","sort");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_douban_id_idx" ON "videos" USING btree ("douban_id") WHERE "douban_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_aliases_gin_idx" ON "videos" USING gin ("aliases");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_actors_trgm_idx" ON "videos" USING gin ("actors" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_genres_trgm_idx" ON "videos" USING gin ("genres" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_director_trgm_idx" ON "videos" USING gin ("director" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "video_sources_source_type_idx" ON "video_sources" USING btree ("source_id","remote_type_id");--> statement-breakpoint
DELETE FROM "ad_fingerprint_videos" afv
WHERE NOT EXISTS (SELECT 1 FROM "videos" v WHERE v."id" = afv."video_id");--> statement-breakpoint
ALTER TABLE "ad_fingerprint_videos" ADD CONSTRAINT "ad_fingerprint_videos_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ad_fingerprint_videos_video_idx" ON "ad_fingerprint_videos" USING btree ("video_id");
