CREATE TABLE "keyword_subs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_key" text NOT NULL,
	"keyword" text NOT NULL,
	"keyword_norm" text NOT NULL,
	"matched_video_id" integer,
	"matched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_key" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"href" text,
	"video_id" integer,
	"push" text DEFAULT 'pending' NOT NULL,
	"delivered_via" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notify_prefs" (
	"user_key" text PRIMARY KEY NOT NULL,
	"prefs" jsonb NOT NULL,
	"last_digest_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_channels" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_key" text NOT NULL,
	"kind" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"config_enc" text NOT NULL,
	"fingerprint" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_key" text NOT NULL,
	"video_id" integer NOT NULL,
	"notify" boolean DEFAULT true NOT NULL,
	"last_notified_ep" integer,
	"finished_notified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "keyword_subs" ADD CONSTRAINT "keyword_subs_matched_video_id_videos_id_fk" FOREIGN KEY ("matched_video_id") REFERENCES "public"."videos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "keyword_subs_user_kw_idx" ON "keyword_subs" USING btree ("user_key","keyword_norm");--> statement-breakpoint
CREATE INDEX "notifications_user_time_idx" ON "notifications" USING btree ("user_key","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notifications_push_idx" ON "notifications" USING btree ("push");--> statement-breakpoint
CREATE UNIQUE INDEX "push_channels_user_fp_idx" ON "push_channels" USING btree ("user_key","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_user_video_idx" ON "subscriptions" USING btree ("user_key","video_id");--> statement-breakpoint
CREATE INDEX "subscriptions_video_idx" ON "subscriptions" USING btree ("video_id");