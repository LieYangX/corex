-- T07 路径与命令安全：stdio 命令结构化（command / args / env / cwd）
-- 旧 command 无引号且无空格 = 单命令（可直接用）；含引号 / 空格无法无歧义拆分 → 保留旧值并标记待修复
--> statement-breakpoint
ALTER TABLE `external_mcp_servers` ADD `stdio_args` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `external_mcp_servers` ADD `stdio_env` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `external_mcp_servers` ADD `stdio_cwd` text;
--> statement-breakpoint
ALTER TABLE `external_mcp_servers` ADD `stdio_needs_fix` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `external_mcp_servers` SET `stdio_needs_fix` = 1
WHERE `transport` = 'stdio'
  AND (instr(`command`, '"') > 0 OR instr(`command`, '''') > 0 OR instr(`command`, '`') > 0 OR instr(`command`, ' ') > 0);
