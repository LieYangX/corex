-- T01 配置作用域模型：会话模型引用 + 模型连接目录 + 旧模型兼容映射
-- 凭据不落库：agent_model_connections.secret_ref 仅存 SecretStore 引用，读取经掩码
--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `model_ref` text;
--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `agent_role_id` integer;
--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `config_revision` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
-- 模型连接（首版仅 openai-compatible 协议；auth_type 为 api-key / none）
CREATE TABLE `agent_model_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`protocol` text DEFAULT 'openai-compatible' NOT NULL,
	`base_url` text NOT NULL,
	`auth_type` text DEFAULT 'api-key' NOT NULL,
	`secret_ref` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
-- 模型目录（连接内模型；能力三态 supported / unsupported / unknown，未知不等于已支持）
CREATE TABLE `agent_models` (
	`connection_id` text NOT NULL,
	`model_id` text NOT NULL,
	`display_name` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`capabilities_json` text DEFAULT '{"tools":"unknown","vision":"unknown","reasoning":"unknown"}' NOT NULL,
	`context_window` integer,
	`verified_at` text,
	PRIMARY KEY (`connection_id`, `model_id`),
	FOREIGN KEY (`connection_id`) REFERENCES `agent_model_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- 旧模型配置 key / 角色 model 字段 → 新连接与模型映射（兼容迁移，不删除旧字段）
CREATE TABLE `agent_legacy_model_map` (
	`legacy_key` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`model_id` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_agent_models_connection` ON `agent_models` (`connection_id`);--> statement-breakpoint
CREATE INDEX `idx_agent_legacy_model_map_conn` ON `agent_legacy_model_map` (`connection_id`);
