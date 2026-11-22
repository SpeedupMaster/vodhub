CREATE TABLE "health_checks" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_id" integer NOT NULL,
	"layer" text NOT NULL,
	"ok" boolean NOT NULL,
	"latency_ms" integer,
	"speed_kbps" integer,
	"detail" text DEFAULT '' NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "play_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_id" integer NOT NULL,
	"line_id" integer NOT NULL,
	"episode_id" integer,
	"user_key" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_health" (
	"source_id" integer PRIMARY KEY NOT NULL,
	"breaker" text DEFAULT 'closed' NOT NULL,
	"consecutive_fails" integer DEFAULT 0 NOT NULL,
	"open_count" integer DEFAULT 0 NOT NULL,
	"open_until" timestamp with time zone,
	"status" text DEFAULT 'unknown' NOT NULL,
	"score" integer,
	"parts" jsonb,
	"api_latency_ms" integer,
	"latest_data_at" timestamp with time zone,
	"last_check_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "backup_urls" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_reports" ADD CONSTRAINT "play_reports_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_health" ADD CONSTRAINT "source_health_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "health_checks_source_time_idx" ON "health_checks" USING btree ("source_id","checked_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "health_checks_time_idx" ON "health_checks" USING btree ("checked_at");--> statement-breakpoint
CREATE INDEX "play_reports_line_time_idx" ON "play_reports" USING btree ("line_id","created_at");--> statement-breakpoint
CREATE INDEX "play_reports_source_time_idx" ON "play_reports" USING btree ("source_id","created_at");--> statement-breakpoint
CREATE INDEX "play_reports_time_idx" ON "play_reports" USING btree ("created_at");