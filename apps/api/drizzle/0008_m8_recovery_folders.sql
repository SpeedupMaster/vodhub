CREATE TABLE "email_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_key" text NOT NULL,
	"purpose" text NOT NULL,
	"channel_id" integer,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "favorite_folders" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_key" text NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "favorites" ADD COLUMN "folder_id" integer;--> statement-breakpoint
ALTER TABLE "favorites" ADD COLUMN "note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "push_channels" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_codes" ADD CONSTRAINT "email_codes_channel_id_push_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."push_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_codes_user_idx" ON "email_codes" USING btree ("user_key","purpose");--> statement-breakpoint
CREATE UNIQUE INDEX "favorite_folders_user_name_uq" ON "favorite_folders" USING btree ("user_key","name");--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_folder_id_favorite_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."favorite_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- 已有的邮件渠道视为已验证，升级后继续推送
UPDATE "push_channels" SET "verified_at" = "created_at";
