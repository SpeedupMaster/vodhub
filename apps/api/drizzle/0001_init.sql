CREATE TABLE "categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "categories_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "collect_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_id" integer NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"pages" integer DEFAULT 0 NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"updated" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "episodes" (
	"id" serial PRIMARY KEY NOT NULL,
	"line_id" integer NOT NULL,
	"sort" integer NOT NULL,
	"label" text NOT NULL,
	"ep_no" integer,
	"url" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "play_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"video_source_id" integer NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_id" integer NOT NULL,
	"remote_type_id" integer NOT NULL,
	"remote_name" text NOT NULL,
	"remote_parent_id" integer,
	"category_id" integer
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"api_url" text NOT NULL,
	"format" text DEFAULT 'json' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"weight" integer DEFAULT 50 NOT NULL,
	"headers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_interval_ms" integer DEFAULT 500 NOT NULL,
	"full_cursor_page" integer,
	"last_collected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "video_sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"video_id" integer NOT NULL,
	"source_id" integer NOT NULL,
	"remote_vod_id" text NOT NULL,
	"remote_title" text NOT NULL,
	"remote_type_id" integer,
	"remote_updated_at" timestamp with time zone,
	"remarks" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "videos" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"title_norm" text NOT NULL,
	"title_pinyin" text DEFAULT '' NOT NULL,
	"title_initials" text DEFAULT '' NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"year" integer,
	"area" text,
	"lang" text,
	"category_id" integer,
	"genres" text,
	"director" text,
	"actors" text,
	"description" text,
	"poster" text,
	"remarks" text,
	"is_finished" boolean DEFAULT false NOT NULL,
	"total_eps" integer,
	"latest_ep" integer,
	"douban_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch_history" (
	"user_key" text NOT NULL,
	"video_id" integer NOT NULL,
	"ep_key" text NOT NULL,
	"ep_label" text NOT NULL,
	"line_id" integer,
	"position_sec" real DEFAULT 0 NOT NULL,
	"duration_sec" real DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_history_user_key_video_id_pk" PRIMARY KEY("user_key","video_id")
);
--> statement-breakpoint
ALTER TABLE "collect_runs" ADD CONSTRAINT "collect_runs_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_line_id_play_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."play_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_lines" ADD CONSTRAINT "play_lines_video_source_id_video_sources_id_fk" FOREIGN KEY ("video_source_id") REFERENCES "public"."video_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_categories" ADD CONSTRAINT "source_categories_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_categories" ADD CONSTRAINT "source_categories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_sources" ADD CONSTRAINT "video_sources_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_sources" ADD CONSTRAINT "video_sources_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_history" ADD CONSTRAINT "watch_history_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collect_runs_started_idx" ON "collect_runs" USING btree ("started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "episodes_line_sort_idx" ON "episodes" USING btree ("line_id","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "play_lines_vs_name_uq" ON "play_lines" USING btree ("video_source_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "source_categories_source_remote_uq" ON "source_categories" USING btree ("source_id","remote_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "video_sources_source_remote_uq" ON "video_sources" USING btree ("source_id","remote_vod_id");--> statement-breakpoint
CREATE INDEX "video_sources_video_idx" ON "video_sources" USING btree ("video_id");--> statement-breakpoint
CREATE INDEX "videos_category_updated_idx" ON "videos" USING btree ("category_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "videos_title_norm_idx" ON "videos" USING btree ("title_norm");--> statement-breakpoint
CREATE INDEX "videos_title_norm_trgm_idx" ON "videos" USING gin ("title_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "videos_title_pinyin_trgm_idx" ON "videos" USING gin ("title_pinyin" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "watch_history_user_updated_idx" ON "watch_history" USING btree ("user_key","updated_at" DESC NULLS LAST);