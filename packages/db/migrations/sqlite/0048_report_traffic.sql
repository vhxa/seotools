CREATE TABLE `search_console_issue_traffic` (
	`crawl_id` text PRIMARY KEY NOT NULL,
	`snapshot_id` text NOT NULL,
	`key` text NOT NULL,
	`summary` text NOT NULL,
	`computed_at` integer NOT NULL,
	FOREIGN KEY (`crawl_id`) REFERENCES `crawls`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`snapshot_id`) REFERENCES `search_console_snapshots`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `report_links` ADD `issue_order` text DEFAULT 'importance' NOT NULL;