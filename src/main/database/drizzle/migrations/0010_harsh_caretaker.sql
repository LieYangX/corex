CREATE TABLE `kb_doc_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_path` text NOT NULL,
	`md_path` text NOT NULL,
	`source_ext` text NOT NULL,
	`converted_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kb_doc_links_source_path_unique` ON `kb_doc_links` (`source_path`);