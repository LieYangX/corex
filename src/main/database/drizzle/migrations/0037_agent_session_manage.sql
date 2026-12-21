-- T16 会话管理：归档 / 清空上下文 / 压缩摘要
-- 归档不删除会话；清空上下文只推进历史起点（消息保留）；摘要记录来源边界
--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `archived` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `context_base_seq` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `context_summary` text;
