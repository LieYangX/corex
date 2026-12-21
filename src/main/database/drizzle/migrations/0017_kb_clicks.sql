CREATE TABLE `kb_clicks` (
    `file_path` text PRIMARY KEY NOT NULL,
    `click_count` integer DEFAULT 0 NOT NULL,
    `updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
