-- 统一工具定义层落地：会话级执行清单更名 plan_add / plan_update
-- （todo_add / todo_update 归位「工作台待办」语义，与 MCP 工具同名同义；内置智能体直接注入同一份工具）
-- 仅更新 builtin=1 的内置角色；用户自定义角色不受影响。
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = REPLACE(`tools`, '"todo_add"', '"plan_add"')
WHERE `builtin` = 1 AND `tools` LIKE '%todo_add%';
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = REPLACE(`tools`, '"todo_update"', '"plan_update"')
WHERE `builtin` = 1 AND `tools` LIKE '%todo_update%';
--> statement-breakpoint
-- coder 人设文案同步（执行步骤清单）
UPDATE `agent_roles`
SET `persona` = REPLACE(
	`persona`,
	'用 todo_add 建立待办、todo_update 逐项勾选推进',
	'用 plan_add 建立执行步骤、plan_update 逐项勾选推进'
)
WHERE `role_key` = 'coder' AND `builtin` = 1;
--> statement-breakpoint
-- main 角色补充工作台待办可见（todo_list / todo_stats 与用户首页同一份数据）
UPDATE `agent_roles`
SET `tools` = REPLACE(`tools`, '"mem_add"', '"mem_add","todo_list","todo_stats"')
WHERE `role_key` = 'main' AND `builtin` = 1 AND `tools` NOT LIKE '%todo_list%';
