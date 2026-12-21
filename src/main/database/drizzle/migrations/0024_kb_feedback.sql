-- v3.0 反馈闭环 + 语义缓存
-- 1) kb_feedback 事件流表（点击 / 停留 / 跳过 / 显式反馈，半衰衰减计数）
-- 2) kb_semantic_cache 语义缓存表（近似问句命中，GPTCache 思路）

CREATE TABLE IF NOT EXISTS `kb_feedback` (
    `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
    `file_path` text NOT NULL,
    `event_type` text NOT NULL,
    `dwell_ms` integer,
    `event_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);

CREATE INDEX IF NOT EXISTS `idx_kb_feedback_path` ON `kb_feedback` (`file_path`);
CREATE INDEX IF NOT EXISTS `idx_kb_feedback_type` ON `kb_feedback` (`event_type`);

CREATE TABLE IF NOT EXISTS `kb_semantic_cache` (
    `cache_key` text PRIMARY KEY NOT NULL,
    `query_text` text NOT NULL,
    `query_embedding` blob NOT NULL,
    `payload_json` text NOT NULL,
    `created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);

CREATE INDEX IF NOT EXISTS `idx_kb_semantic_cache_created` ON `kb_semantic_cache` (`created_at`);
