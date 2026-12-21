-- T06 MCP Schema 与选择：外部服务器工具选择模式
-- 旧 enabled_tools 空数组迁移 all（历史语义 = 全部），非空迁移 selected
--> statement-breakpoint
ALTER TABLE `external_mcp_servers` ADD `tool_selection` text DEFAULT 'selected' NOT NULL;
--> statement-breakpoint
UPDATE `external_mcp_servers` SET `tool_selection` = 'all' WHERE `enabled_tools` = '[]';
--> statement-breakpoint
UPDATE `external_mcp_servers` SET `tool_selection` = 'selected' WHERE `enabled_tools` != '[]';
