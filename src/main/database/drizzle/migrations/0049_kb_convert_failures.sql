-- 文档转换失败记录：转换失败的源文档不再每轮自动重试。
-- 记录源文档当时的 mtime：文件被修改后记录自动失效，下一轮维护重新尝试转换。
-- 手动点「转换」仍然会强制重试（成功后自动清除记录）。
CREATE TABLE `kb_convert_failures` (
	`source_path` text PRIMARY KEY NOT NULL,
	`file_name` text NOT NULL,
	`source_mtime` text DEFAULT '' NOT NULL,
	`error` text DEFAULT '' NOT NULL,
	`failed_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
