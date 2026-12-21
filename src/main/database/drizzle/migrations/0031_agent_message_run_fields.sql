-- T03 运行接线：agent_messages 增加运行关联与最终/部分标记
--> statement-breakpoint
ALTER TABLE `agent_messages` ADD `run_id` text;
--> statement-breakpoint
ALTER TABLE `agent_messages` ADD `is_final` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_messages` ADD `is_partial` integer DEFAULT 0 NOT NULL;
