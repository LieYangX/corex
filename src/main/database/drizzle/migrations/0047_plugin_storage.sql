-- 内嵌插件私有键值存储：按 plugin_key 隔离，值为 JSON 序列化文本。
-- 用于插件页面保存偏好 / 最近一次结果等轻量状态（重数据仍走插件私有目录）。
--> statement-breakpoint
CREATE TABLE `plugin_storage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plugin_key` text NOT NULL,
	`key` text NOT NULL,
	`value` text DEFAULT 'null' NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plugin_storage_key_idx` ON `plugin_storage` (`plugin_key`,`key`);
