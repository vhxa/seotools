CREATE TABLE `search_console_daily` (
	`domain_id` text NOT NULL,
	`day` text NOT NULL,
	`clicks` real NOT NULL,
	`impressions` real NOT NULL,
	`ctr` real NOT NULL,
	`position` real NOT NULL,
	PRIMARY KEY(`domain_id`, `day`),
	FOREIGN KEY (`domain_id`) REFERENCES `search_console_links`(`domain_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `search_console_inspections` (
	`domain_id` text NOT NULL,
	`url_hash` text NOT NULL,
	`base_hash` text NOT NULL,
	`url` text NOT NULL,
	`inspected_at` integer NOT NULL,
	`result` text NOT NULL,
	`refused_status` integer,
	PRIMARY KEY(`domain_id`, `url_hash`),
	FOREIGN KEY (`domain_id`) REFERENCES `search_console_links`(`domain_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_console_inspections_base_idx` ON `search_console_inspections` (`domain_id`,`base_hash`);--> statement-breakpoint
CREATE TABLE `search_console_links` (
	`domain_id` text PRIMARY KEY NOT NULL,
	`property` text NOT NULL,
	`budget` integer DEFAULT 200 NOT NULL,
	`last_attempt` integer,
	`last_success` integer,
	`updated_at` integer NOT NULL,
	`outcome` text,
	`run_key` text,
	`progress` text,
	`inspection_day` text,
	`inspection_attempts` integer DEFAULT 0 NOT NULL,
	`quota_day` text,
	`refused_day` text,
	`refusal_streak` integer DEFAULT 0 NOT NULL,
	`last_inspected` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`domain_id`) REFERENCES `domains`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `search_console_pages` (
	`snapshot_id` text NOT NULL,
	`url_hash` text NOT NULL,
	`base_hash` text NOT NULL,
	`url` text NOT NULL,
	`clicks` real NOT NULL,
	`impressions` real NOT NULL,
	`ctr` real NOT NULL,
	`position` real NOT NULL,
	PRIMARY KEY(`snapshot_id`, `url_hash`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `search_console_snapshots`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_console_pages_base_idx` ON `search_console_pages` (`snapshot_id`,`base_hash`);--> statement-breakpoint
CREATE INDEX `search_console_pages_traffic_idx` ON `search_console_pages` (`snapshot_id`,`clicks`,`impressions`,`url_hash`);--> statement-breakpoint
CREATE TABLE `search_console_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`domain_id` text NOT NULL,
	`property` text NOT NULL,
	`final_day` text NOT NULL,
	`current_start` text NOT NULL,
	`previous_start` text NOT NULL,
	`previous_end` text NOT NULL,
	`started_at` integer NOT NULL,
	`fetched_at` integer,
	`current_rows` integer DEFAULT 0 NOT NULL,
	`outside` integer DEFAULT 0 NOT NULL,
	`truncated` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`domain_id`) REFERENCES `search_console_links`(`domain_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_console_snapshots_domain_idx` ON `search_console_snapshots` (`domain_id`,`fetched_at`);