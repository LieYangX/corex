-- 首页快捷启动程序表（点击一键打开，SQLite 持久化，path 唯一）
CREATE TABLE IF NOT EXISTS `launch_programs` (
    `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
    `name` text NOT NULL,
    `path` text NOT NULL,
    `created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS `launch_programs_path_unique` ON `launch_programs` (`path`);
