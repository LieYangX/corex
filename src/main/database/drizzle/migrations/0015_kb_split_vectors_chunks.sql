CREATE TABLE `kb_chunks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_path` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`chunk_text` text NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
INSERT INTO `kb_chunks` (`file_path`, `chunk_index`, `chunk_text`)
SELECT `file_path`, `chunk_index`, `chunk_text` FROM `kb_vectors`;
--> statement-breakpoint
CREATE INDEX `idx_kb_chunks_path` ON `kb_chunks` (`file_path`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_kb_chunks_path_chunk` ON `kb_chunks` (`file_path`,`chunk_index`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_kb_vectors_path_chunk` ON `kb_vectors` (`file_path`,`chunk_index`);--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS `kb_fts` USING fts5(
    `chunk_text`,
    `file_path` UNINDEXED,
    `chunk_index` UNINDEXED,
    tokenize = 'trigram'
);
--> statement-breakpoint
INSERT INTO `kb_fts` (`file_path`, `chunk_index`, `chunk_text`)
SELECT `file_path`, `chunk_index`, `chunk_text` FROM `kb_vectors`;
--> statement-breakpoint
ALTER TABLE `kb_vectors` DROP COLUMN `chunk_text`;
