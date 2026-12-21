-- v3.0 索引升级：Parent-Child 分层（Small-to-Big）
-- 1) kb_sections 父段表（返回 / 组装单位，标题级 section）
-- 2) kb_chunks / kb_vectors 追加 section_index 列（child → parent 映射）

CREATE TABLE IF NOT EXISTS `kb_sections` (
    `file_path` text NOT NULL,
    `section_index` integer NOT NULL,
    `section_title` text,
    `section_text` text NOT NULL,
    `created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
    PRIMARY KEY (`file_path`, `section_index`)
);

CREATE INDEX IF NOT EXISTS `idx_kb_sections_path` ON `kb_sections` (`file_path`);

-- 旧库无此列：ALTER TABLE ADD COLUMN（已迁移的新库幂等跳过）
ALTER TABLE `kb_chunks` ADD COLUMN `section_index` integer;
ALTER TABLE `kb_vectors` ADD COLUMN `section_index` integer;

CREATE INDEX IF NOT EXISTS `idx_kb_chunks_section` ON `kb_chunks` (`file_path`, `section_index`);
