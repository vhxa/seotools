CREATE TABLE "crawl_change_summaries" (
	"target_ref" integer PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"summary" text NOT NULL,
	"computed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "crawls" ADD COLUMN "analysis_token" text;--> statement-breakpoint
ALTER TABLE "crawl_change_summaries" ADD CONSTRAINT "crawl_change_summaries_target_ref_crawls_ref_fk" FOREIGN KEY ("target_ref") REFERENCES "public"."crawls"("ref") ON DELETE cascade ON UPDATE no action;