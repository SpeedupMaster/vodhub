CREATE TABLE "ad_rule_hits" (
	"day" text NOT NULL,
	"rule" text NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ad_rule_hits_day_rule_pk" PRIMARY KEY("day","rule")
);
--> statement-breakpoint
CREATE TABLE "ad_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"pattern" text NOT NULL,
	"points" integer DEFAULT 100 NOT NULL,
	"source_id" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "video_prefs" (
	"user_key" text NOT NULL,
	"video_id" integer NOT NULL,
	"intro_sec" real,
	"outro_sec" real,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_prefs_user_key_video_id_pk" PRIMARY KEY("user_key","video_id")
);
--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "ad_filter" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_rules" ADD CONSTRAINT "ad_rules_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_prefs" ADD CONSTRAINT "video_prefs_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;