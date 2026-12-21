-- T13 技能按需加载：内置角色追加 skill_load / skill_read_resource 工具
-- 保留原有工具集并追加两个技能加载工具（索引只注入名称/描述，正文按需加载）
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = '["delegate_task","fs_list","fs_read","fs_write","fs_edit","fs_search","run_command","todo_add","todo_update","kb_search","mem_recall","mem_add","skill_load","skill_read_resource"]'
WHERE `role_key` = 'main';
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = '["fs_list","kb_search","mem_recall","todo_add","skill_load","skill_read_resource"]'
WHERE `role_key` = 'planner';
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = '["fs_list","fs_read","fs_write","fs_edit","fs_search","run_command","todo_add","todo_update","kb_search","mem_recall","mem_add","skill_load","skill_read_resource"]'
WHERE `role_key` = 'coder';
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = '["fs_read","fs_search","kb_search","mem_recall","skill_load","skill_read_resource"]'
WHERE `role_key` = 'reviewer';
--> statement-breakpoint
UPDATE `agent_roles`
SET `tools` = '["mem_recall","skill_load","skill_read_resource"]'
WHERE `role_key` = 'summarizer';
