-- P2.3 状态持久化（方案 2026-09-14 §9 P2）：
-- 1) agent_session_plans：会话执行清单（plan_add / plan_update）落库，
--    内存缓存写穿，重启后按会话恢复，不再只依赖消息历史重放；
-- 2) agent_questions：ask_user 提问与答案落库（pending / answered / expired），
--    重启后可按会话回看问答并判断提问状态。
--> statement-breakpoint
CREATE TABLE `agent_session_plans` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`title` text NOT NULL,
	`done` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_agent_session_plans_session_item` ON `agent_session_plans` (`session_id`,`item_id`);
--> statement-breakpoint
CREATE TABLE `agent_questions` (
	`question_id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`session_id` integer NOT NULL,
	`questions_json` text NOT NULL,
	`answers_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text DEFAULT (datetime('now','localtime')) NOT NULL,
	`answered_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_questions_session` ON `agent_questions` (`session_id`,`created_at`);
