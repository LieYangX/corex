-- 上下文压缩检查点（方案 2026-09-14 §5.3）：滚动摘要的可追溯记录。
-- agent_sessions.context_summary 继续保存当前生效摘要；本表记录每次压缩的
-- 原文边界 / 摘要 / 模式（auto / forced / fallback）/ 压缩前后 token，供审计与恢复。
-- 摘要失败（fallback）时只写本表、不推进 context_base_seq（方案 §7.2）。
--> statement-breakpoint
CREATE TABLE `agent_context_checkpoints` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`run_id` text,
	`from_seq` integer NOT NULL,
	`to_seq` integer NOT NULL,
	`summary` text NOT NULL,
	`mode` text NOT NULL,
	`before_tokens` integer DEFAULT 0 NOT NULL,
	`after_tokens` integer DEFAULT 0 NOT NULL,
	`source_hash` text,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_context_checkpoints_session` ON `agent_context_checkpoints` (`session_id`,`id`);
