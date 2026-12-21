-- ============================================================
-- 存量任务工作目录统一规范（一次性：迁移按 hash 记录，仅执行一次）
--
-- 统一规则：任务的 workdir = 清洗后的任务标题，
-- 即「系统设置的文件管理根目录 + 任务名称」。
-- (与 createTask 的默认规则一致：Windows 非法字符 < > : " | ? * 替换为 -，
--  反斜杠统一为 /，去尾随空格/点/连字符；清洗后为空时置 NULL)
--
-- 覆盖 0012 回填的旧格式值（如「工作目录/xx」「CoreX/xx.md」等），
-- 同时补齐此前 workdir 为 NULL 的任务。
-- ============================================================

UPDATE tasks
SET workdir = NULLIF(
    rtrim(replace(replace(replace(replace(replace(replace(replace(replace(
        trim(title),
        '<', '-'), '>', '-'), ':', '-'), '"', '-'), '|', '-'), '?', '-'), '*', '-'), '\', '/'),
    ' .-'),
'');

-- 收尾：剥除路径尾部分隔符，统一存值形态
UPDATE tasks
SET workdir = rtrim(workdir, '/')
WHERE workdir IS NOT NULL;
