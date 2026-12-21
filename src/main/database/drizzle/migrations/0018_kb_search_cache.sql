CREATE TABLE `kb_search_cache` (
    `cache_key` text PRIMARY KEY NOT NULL,
    `payload_json` text NOT NULL,
    `created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);

CREATE INDEX `idx_kb_search_cache_created` ON `kb_search_cache` (`created_at`);
