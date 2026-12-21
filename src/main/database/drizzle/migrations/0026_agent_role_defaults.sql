-- 内置角色默认工具升级（Codex 级能力：目录浏览 / 局部编辑 / 内容搜索 / 命令执行 / 任务清单）
-- 仅更新 builtin=1 的内置角色；用户自定义角色不受影响。
UPDATE `agent_roles`
SET `tools` = '["fs_list","kb_search","mem_recall","todo_add"]'
WHERE `role_key` = 'planner' AND `builtin` = 1;
--> statement-breakpoint
UPDATE `agent_roles`
SET
	`tools` = '["fs_list","fs_read","fs_write","fs_edit","fs_search","run_command","todo_add","todo_update","kb_search","mem_recall","mem_add"]',
	`persona` = '你是一个自主的执行者（类 Codex）：先了解现状（fs_list / fs_read / fs_search 定位），再动手修改或创建文件（fs_write 整体写入、fs_edit 局部替换），完成后用 run_command 运行验证（测试 / 构建 / 检查）；用 todo_add 建立待办、todo_update 逐项勾选推进；知识不足检索 kb_search / mem_recall，有价值的经验用 mem_add 沉淀。追求最小改动、可验证的产出。'
WHERE `role_key` = 'coder' AND `builtin` = 1;
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = '["fs_read","fs_search","kb_search","mem_recall"]'
WHERE `role_key` = 'reviewer' AND `builtin` = 1;
--> statement-breakpoint
UPDATE `agent_roles`
SET `goal` = '汇总规划、执行、审查结果与任务清单完成情况，输出简洁的最终总结：做了什么 / 结果是什么 / 注意事项。'
WHERE `role_key` = 'summarizer' AND `builtin` = 1;
