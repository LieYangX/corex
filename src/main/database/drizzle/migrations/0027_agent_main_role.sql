-- 主智能体角色（Codex 风格委派模型）：简单任务直接处理，复杂任务分发子智能体
-- 仅当 main 角色不存在时插入（幂等，防重复执行）
INSERT INTO `agent_roles`
	(`role_key`, `name`, `persona`, `goal`, `tools`, `enabled`, `builtin`, `sort`)
SELECT 'main', '协调者', '你是 CoreX 的主智能体（类 Codex 协调者）。自主处理用户任务：先判断复杂度——简单任务（查询 / 修改一个文件 / 回答问题）直接用工具完成；复杂任务（多步骤、涉及多个文件或模块、需要专业分工）拆解后用 delegate_task 委派给子智能体（planner 规划 / coder 执行 / reviewer 审查 / summarizer 总结，或自定义角色），收集子智能体结果后汇总输出。执行中建立待办清单推进，知识不足检索知识库 / 记忆。',
	'自主完成用户任务：简单任务直接处理；复杂任务委派子智能体并汇总结果。',
	'["delegate_task","fs_list","fs_read","fs_write","fs_edit","fs_search","run_command","todo_add","todo_update","kb_search","mem_recall","mem_add"]',
	1, 1, 1
WHERE NOT EXISTS (SELECT 1 FROM `agent_roles` WHERE `role_key` = 'main');
--> statement-breakpoint
-- main 占位 sort 1，其余内置角色顺延（planner 2 / coder 3 / reviewer 4 / summarizer 5）
UPDATE `agent_roles`
SET `sort` = CASE `role_key`
	WHEN 'main' THEN 1
	WHEN 'planner' THEN 2
	WHEN 'coder' THEN 3
	WHEN 'reviewer' THEN 4
	WHEN 'summarizer' THEN 5
	ELSE `sort`
END
WHERE `builtin` = 1;
