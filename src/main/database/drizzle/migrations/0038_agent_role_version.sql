-- T17 角色版本化 Profile：保存时版本递增（运行引用版本快照）
--> statement-breakpoint
ALTER TABLE `agent_roles` ADD `version` integer DEFAULT 1 NOT NULL;
