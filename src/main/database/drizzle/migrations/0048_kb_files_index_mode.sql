-- 知识库文件索引范围：full 全文索引 / meta 仅元信息与摘要（表格数据、超大文件）。
-- 表格类文件（csv/tsv、xlsx 产物、表格行占比高的 md）与大文件逐行切块既占内存又无检索价值，
-- 改为只索引文件名 / 路径 / 表结构或章节标题，避免无意义的全量向量化。
--> statement-breakpoint
ALTER TABLE `kb_files` ADD `index_mode` text DEFAULT 'full' NOT NULL;
