CREATE TABLE "line_speeds" (
	"user_key" text PRIMARY KEY NOT NULL,
	"book" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cleared_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
