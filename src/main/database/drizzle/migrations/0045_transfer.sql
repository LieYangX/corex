-- 局域网传输：手机 ↔ 电脑 互传文件 / 剪贴板 / 文字。
-- 三张表分别记录设备身份、消息（文字与剪贴板合一条时间线）、文件元数据；
-- 文件本体落盘 data/传输 目录，磁盘是事实源，本表只存元信息。
--> statement-breakpoint
CREATE TABLE `transfer_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`ua` text DEFAULT '' NOT NULL,
	`last_ip` text DEFAULT '' NOT NULL,
	`blocked` integer DEFAULT 0 NOT NULL,
	`first_seen` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`last_seen` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `transfer_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text DEFAULT 'text' NOT NULL,
	`direction` text NOT NULL,
	`device_id` text,
	`device_name` text DEFAULT '' NOT NULL,
	`content` text NOT NULL,
	`pinned` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_transfer_messages_kind` ON `transfer_messages` (`kind`,`id`);
--> statement-breakpoint
CREATE TABLE `transfer_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`direction` text NOT NULL,
	`device_id` text,
	`device_name` text DEFAULT '' NOT NULL,
	`file_name` text NOT NULL,
	`abs_path` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'ready' NOT NULL,
	`downloaded_at` text,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_transfer_files_direction` ON `transfer_files` (`direction`,`status`);
