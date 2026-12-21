-- T05 工具注册与权限：角色外部工具策略
-- 旧角色回填 legacy_all 保持原行为；新角色默认 none（saveRole 写入时不指定）
--> statement-breakpoint
ALTER TABLE `agent_roles` ADD `external_tool_policy` text DEFAULT 'none' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_roles` ADD `selected_external_tools` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
UPDATE `agent_roles` SET `external_tool_policy` = 'legacy_all';
