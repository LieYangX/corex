-- T02 Run 持久化：运行实例 + 运行事件流
-- 时间由应用 new Date().toISOString() 生成（UTC），本迁移不设 DB 默认时间
--> statement-breakpoint
CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` integer NOT NULL,
	`root_run_id` text NOT NULL,
	`parent_run_id` text,
	`request_id` text,
	`request_hash` text,
	`status` text NOT NULL,
	`config_json` text NOT NULL DEFAULT '{}',
	`input_json` text NOT NULL DEFAULT '{}',
	`usage_json` text NOT NULL DEFAULT '{}',
	`error_json` text,
	`started_at` text,
	`finished_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `agent_run_events` (
	`event_id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`schema_version` integer NOT NULL DEFAULT 1,
	`payload_json` text NOT NULL DEFAULT '{}',
	`created_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_agent_run_events_run_seq` ON `agent_run_events` (`run_id`,`seq`);--> statement-breakpoint
CREATE INDEX `idx_agent_runs_session_started` ON `agent_runs` (`session_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_runs_root_started` ON `agent_runs` (`root_run_id`,`started_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `ux_agent_runs_root_request` ON `agent_runs` (`session_id`,`request_id`) WHERE `parent_run_id` IS NULL;
