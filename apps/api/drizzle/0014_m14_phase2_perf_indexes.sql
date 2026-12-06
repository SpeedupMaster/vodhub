CREATE INDEX IF NOT EXISTS "videos_title_trgm_idx" ON "videos" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_title_initials_pattern_idx" ON "videos" USING btree ("title_initials" text_pattern_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_area_trgm_idx" ON "videos" USING gin ("area" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "videos_tmdb_cast_trgm_idx" ON "videos" USING gin ("tmdb_cast" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "watch_days_video_user_idx" ON "watch_days" USING btree ("video_id","user_key");
