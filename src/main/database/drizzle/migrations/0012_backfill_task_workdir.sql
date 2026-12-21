-- ============================================================
-- 存量任务工作目录回填（一次性：迁移按 hash 记录，仅执行一次）
--
-- 旧版本把工作目录写入运行上下文（context.workdir / context.workdirs），
-- 本迁移把这些值回填到一等字段 tasks.workdir，供列表展示 / 文件页标记 /
-- 删除清理使用。新任务已在创建时直写列，回填仅针对 workdir IS NULL 的行。
--
-- 回填优先级（与旧版展示语义一致，任务根目录优先）：
--   1) workdirs 单元素数组：直接取唯一目录
--   2) workdirs 多元素数组：按段级最长公共前缀（任务根目录）
--   3) 无 workdirs、仅有单值 workdir（最后一次创建的目录，兜底）
-- ============================================================

-- 1) workdirs 单元素数组：直接取唯一目录
UPDATE tasks
SET workdir = json_extract(context, '$.workdirs[0]')
WHERE workdir IS NULL
  AND json_type(context, '$.workdirs') = 'array'
  AND json_array_length(context, '$.workdirs') = 1
  AND json_extract(context, '$.workdirs[0]') != '';

-- 2) workdirs 多元素数组：按段级最长公共前缀取任务根目录
--    split 把每个路径按 '/'（与 '\' 统一）拆成 (路径序号, 段号, 段值) 行，
--    段号上所有路径取值全等且无路径缺位即公共段，取深度再拼回前缀。
WITH RECURSIVE
cand(id, ctx) AS (
    SELECT id, context
    FROM tasks
    WHERE workdir IS NULL
      AND json_type(context, '$.workdirs') = 'array'
      AND json_array_length(context, '$.workdirs') > 1
),
idx(id, i, ctx) AS (
    SELECT id, 0, ctx FROM cand
    UNION ALL
    SELECT id, i + 1, ctx FROM idx
    WHERE i + 1 < json_array_length(ctx, '$.workdirs')
),
split(id, i, pos, rest, seg) AS (
    SELECT
        id,
        i,
        1,
        substr(rest0, instr(rest0, '/') + 1),
        substr(rest0, 1, instr(rest0, '/') - 1)
    FROM (
        SELECT
            id,
            i,
            replace(json_extract(ctx, '$.workdirs[' || i || ']'), '\', '/') || '/' AS rest0
        FROM idx
    )
    UNION ALL
    SELECT
        id,
        i,
        pos + 1,
        substr(rest, instr(rest, '/') + 1),
        substr(rest, 1, instr(rest, '/') - 1)
    FROM split
    WHERE instr(rest, '/') > 0
),
commonsegs AS (
    SELECT s.id, s.pos
    FROM split s
    WHERE s.seg != ''
    GROUP BY s.id, s.pos
    HAVING count(DISTINCT s.seg) = 1
       AND count(*) = (SELECT count(*) FROM idx i2 WHERE i2.id = s.id)
),
depths AS (
    SELECT id, max(pos) AS depth FROM commonsegs GROUP BY id
),
roots AS (
    SELECT d.id,
           (SELECT group_concat(seg, '/') FROM (
                SELECT s.seg
                FROM split s
                WHERE s.id = d.id AND s.i = 0 AND s.pos <= d.depth AND s.seg != ''
                ORDER BY s.pos
           )) AS root
    FROM depths d
)
UPDATE tasks
SET workdir = NULLIF((SELECT root FROM roots r WHERE r.id = tasks.id), '')
WHERE workdir IS NULL
  AND EXISTS (SELECT 1 FROM roots r WHERE r.id = tasks.id);

-- 3) 无 workdirs 数组、仅有单值 workdir（旧数据兜底：最后一次创建的目录）
UPDATE tasks
SET workdir = json_extract(context, '$.workdir')
WHERE workdir IS NULL
  AND json_type(context, '$.workdirs') IS NULL
  AND json_type(context, '$.workdir') = 'text'
  AND json_extract(context, '$.workdir') != '';

-- 4) 收尾：剥除路径尾部分隔符，统一存值形态（如 "a/b/" → "a/b"）
UPDATE tasks
SET workdir = rtrim(workdir, '/\')
WHERE workdir IS NOT NULL;
