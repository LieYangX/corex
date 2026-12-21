-- 插件声明式权限体系：plugins 表增加已确认授权列
-- 存量内置插件按文件能力全量授权；存量外部插件视为历史隐式确认（全量授权）
ALTER TABLE plugins ADD COLUMN approved_permissions text NOT NULL DEFAULT '[]';

UPDATE plugins
SET approved_permissions = '["fs:read","fs:write"]'
WHERE source = 'builtin' AND approved_permissions = '[]';

UPDATE plugins
SET approved_permissions = '["fs:read","fs:write","fs:delete","http","db:read","db:write","config","process","system"]'
WHERE source = 'external' AND approved_permissions = '[]';
