-- 附件持久化：发送时把附件复制到 data/attachments/<sessionId>/，元信息与消息关联。
-- agent_messages.content.attachments 继续保留随消息的展示信息（含存储路径），
-- 本表为权威元信息（原始文件名 / 类型 / MIME / 字节 / 存储相对路径），
-- 会话删除时级联删除记录，磁盘目录由删除会话流程清理。
--> statement-breakpoint
CREATE TABLE `agent_attachments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`message_id` integer,
	`run_id` text,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`mime` text,
	`size` integer DEFAULT 0 NOT NULL,
	`path` text NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `agent_messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_attachments_message` ON `agent_attachments` (`message_id`);
--> statement-breakpoint
CREATE INDEX `idx_agent_attachments_session` ON `agent_attachments` (`session_id`,`id`);
