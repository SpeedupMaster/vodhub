CREATE TABLE "favorites" (
	"user_key" text NOT NULL,
	"video_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_user_key_video_id_pk" PRIMARY KEY("user_key","video_id")
);
--> statement-breakpoint
CREATE TABLE "watch_days" (
	"user_key" text NOT NULL,
	"day" date NOT NULL,
	"video_id" integer NOT NULL,
	"seconds" real DEFAULT 0 NOT NULL,
	"episodes" text[] DEFAULT '{}'::text[] NOT NULL,
	"completed" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_days_user_key_day_video_id_pk" PRIMARY KEY("user_key","day","video_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "hidden_categories" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_days" ADD CONSTRAINT "watch_days_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "favorites_user_created_idx" ON "favorites" USING btree ("user_key","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "watch_days_user_day_idx" ON "watch_days" USING btree ("user_key","day");