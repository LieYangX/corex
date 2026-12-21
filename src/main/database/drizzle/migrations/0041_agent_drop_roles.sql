-- 砍掉子智能体（多角色编排 / delegate_task 委派）：
-- 删除 agent_roles 角色表与会话上的角色引用列，主智能体改为固定单角色。
-- 历史子运行记录保留（agent_runs.parent_run_id 兼容），不影响运行树查询。
--> statement-breakpoint
ALTER TABLE `agent_sessions` DROP COLUMN `agent_role_id`;
--> statement-breakpoint
DROP TABLE `agent_roles`;
