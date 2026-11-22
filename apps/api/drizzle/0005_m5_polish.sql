CREATE TABLE "ad_fingerprint_videos" (
	"key" text NOT NULL,
	"video_id" integer NOT NULL,
	CONSTRAINT "ad_fingerprint_videos_key_video_id_pk" PRIMARY KEY("key","video_id")
);
--> statement-breakpoint
CREATE TABLE "ad_fingerprints" (
	"key" text PRIMARY KEY NOT NULL,
	"sample_url" text NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"video_count" integer DEFAULT 0 NOT NULL,
	"seen_count" integer DEFAULT 0 NOT NULL,
	"duration_sec" real,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "episode_updates" (
	"id" serial PRIMARY KEY NOT NULL,
	"video_id" integer NOT NULL,
	"from_ep" integer,
	"to_ep" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "merge_candidates" (
	"id" serial PRIMARY KEY NOT NULL,
	"video_id" integer NOT NULL,
	"target_id" integer NOT NULL,
	"score" real NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_status" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_id" integer;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_type" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_season" integer;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_title" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "rating" real;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_poster" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "backdrop" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_overview" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_cast" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "air_dates" jsonb;--> statement-breakpoint
ALTER TABLE "ad_fingerprint_videos" ADD CONSTRAINT "ad_fingerprint_videos_key_ad_fingerprints_key_fk" FOREIGN KEY ("key") REFERENCES "public"."ad_fingerprints"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_updates" ADD CONSTRAINT "episode_updates_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge_candidates" ADD CONSTRAINT "merge_candidates_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge_candidates" ADD CONSTRAINT "merge_candidates_target_id_videos_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_fingerprints_status_idx" ON "ad_fingerprints" USING btree ("status","video_count" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "episode_updates_video_at_idx" ON "episode_updates" USING btree ("video_id","at");--> statement-breakpoint
CREATE INDEX "episode_updates_at_idx" ON "episode_updates" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "merge_candidates_pair_uq" ON "merge_candidates" USING btree ("video_id","target_id");--> statement-breakpoint
CREATE INDEX "merge_candidates_status_idx" ON "merge_candidates" USING btree ("status");