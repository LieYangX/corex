-- AI 记忆系统：跨会话长期记忆（复用向量引擎，与知识库平级）
-- ai_memories 记忆本体 + mem_vectors 记忆向量 + mem_fts 关键词虚拟表
CREATE TABLE `ai_memories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text DEFAULT 'fact' NOT NULL,
	`content` text NOT NULL,
	`importance` integer DEFAULT 5 NOT NULL,
	`ttl_hours` integer,
	`expires_at` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`source_id` text,
	`link_path` text,
	`access_count` integer DEFAULT 0 NOT NULL,
	`last_access_at` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mem_vectors` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`memory_id` integer NOT NULL,
	`embedding` blob NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	FOREIGN KEY (`memory_id`) REFERENCES `ai_memories`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_ai_memories_type` ON `ai_memories` (`type`);--> statement-breakpoint
CREATE INDEX `idx_ai_memories_status` ON `ai_memories` (`status`);--> statement-breakpoint
CREATE INDEX `idx_ai_memories_source` ON `ai_memories` (`source`,`source_id`);--> statement-breakpoint
CREATE INDEX `idx_mem_vectors_memory` ON `mem_vectors` (`memory_id`);--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS `mem_fts` USING fts5(
    `memory_id` UNINDEXED,
    `content`,
    tokenize = 'trigram'
);
