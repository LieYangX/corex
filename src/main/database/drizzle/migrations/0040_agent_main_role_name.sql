-- 主智能体改名「CoreX」：main 角色是用户直接对话的智能体本体，
-- 不再以分工角色「协调者」自称（子智能体才是分工角色）。
-- 仅改默认名「协调者」，用户已自定义的 main 名称保留不覆盖。
--> statement-breakpoint
UPDATE `agent_roles`
SET `name` = 'CoreX'
WHERE `role_key` = 'main' AND `builtin` = 1 AND `name` = '协调者';
