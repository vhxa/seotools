CREATE TABLE `crawl_change_summaries` (
	`target_ref` integer PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`summary` text NOT NULL,
	`computed_at` integer NOT NULL,
	FOREIGN KEY (`target_ref`) REFERENCES `crawls`(`ref`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `crawls` ADD `analysis_token` text;