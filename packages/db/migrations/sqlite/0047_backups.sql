CREATE TABLE `backups` (
	`id` text PRIMARY KEY NOT NULL,
	`file_name` text,
	`size` integer,
	`created_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`trigger` text NOT NULL,
	`app_version` text NOT NULL,
	`migrations` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `backups_file_name_idx` ON `backups` (`file_name`);--> statement-breakpoint
CREATE INDEX `backups_created_idx` ON `backups` (`status`,`created_at`);