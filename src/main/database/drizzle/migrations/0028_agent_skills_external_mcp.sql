-- 智能体技能表 + 外部 MCP 服务器表（设置智能体页：Skill 管理 / MCP 管理）
-- agent_skills：技能文档库，每个技能一份 Markdown 内容，启用后注入智能体提示词；
--   内置技能（corex-work-protocol 等）随程序预置（skill.service 首次启动 ensureBuiltinSkills）。
-- external_mcp_servers：外部 MCP 服务器配置，内置智能体以 MCP Client 连接并挂载其工具。
CREATE TABLE `agent_skills` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`skill_key` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`builtin` integer DEFAULT 0 NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_skills_skill_key_unique` ON `agent_skills` (`skill_key`);--> statement-breakpoint
CREATE INDEX `idx_agent_skills_enabled` ON `agent_skills` (`enabled`,`sort`);--> statement-breakpoint
CREATE TABLE `external_mcp_servers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`transport` text DEFAULT 'http' NOT NULL,
	`url` text DEFAULT '' NOT NULL,
	`token` text DEFAULT '' NOT NULL,
	`command` text,
	`enabled` integer DEFAULT 0 NOT NULL,
	`enabled_tools` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_mcp_servers_name_unique` ON `external_mcp_servers` (`name`);--> statement-breakpoint
CREATE INDEX `idx_external_mcp_enabled` ON `external_mcp_servers` (`enabled`);
