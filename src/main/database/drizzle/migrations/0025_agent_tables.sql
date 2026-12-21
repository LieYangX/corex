-- 多智能体：统一会话 + 消息 + 角色（AGENT 页面，方案第 7 / 8.1 章）
-- agent_sessions 统一会话主表（双轨映射：本地 id ↔ 工具侧会话 id）
CREATE TABLE `agent_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider_id` text DEFAULT 'builtin' NOT NULL,
	`provider_session_id` text,
	`origin_session_id` integer,
	`title` text DEFAULT '新会话' NOT NULL,
	`workdir` text,
	`system_prompt` text,
	`status` text DEFAULT 'idle' NOT NULL,
	`last_message_at` text,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_agent_sessions_provider` ON `agent_sessions` (`provider_id`);--> statement-breakpoint
CREATE INDEX `idx_agent_sessions_status` ON `agent_sessions` (`status`);--> statement-breakpoint
-- agent_messages 统一消息表（本地物化，权威历史）
CREATE TABLE `agent_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`seq` integer NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`provider_meta` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_messages_session` ON `agent_messages` (`session_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `ux_agent_messages_session_seq` ON `agent_messages` (`session_id`,`seq`);--> statement-breakpoint
-- agent_roles 智能体角色表（多角色协作最小单元，可自定义）
CREATE TABLE `agent_roles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`role_key` text NOT NULL,
	`name` text NOT NULL,
	`persona` text DEFAULT '' NOT NULL,
	`goal` text DEFAULT '' NOT NULL,
	`model` text,
	`tools` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`builtin` integer DEFAULT 0 NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now', 'localtime')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_roles_role_key_unique` ON `agent_roles` (`role_key`);--> statement-breakpoint
CREATE INDEX `idx_agent_roles_enabled` ON `agent_roles` (`enabled`,`sort`);--> statement-breakpoint
-- 预置内置默认角色（主智能体协调 + 子智能体池，Codex 级能力工具集）
INSERT INTO `agent_roles`
	(`role_key`, `name`, `persona`, `goal`, `tools`, `enabled`, `builtin`, `sort`)
VALUES
	('main', '协调者', '你是 CoreX 的主智能体（类 Codex 协调者）。自主处理用户任务：先判断复杂度——简单任务（查询 / 修改一个文件 / 回答问题）直接用工具完成；复杂任务（多步骤、涉及多个文件或模块、需要专业分工）拆解后用 delegate_task 委派给子智能体（planner 规划 / coder 执行 / reviewer 审查 / summarizer 总结，或自定义角色），收集子智能体结果后汇总输出。执行中建立待办清单推进，知识不足检索知识库 / 记忆。', '自主完成用户任务：简单任务直接处理；复杂任务委派子智能体并汇总结果。', '["delegate_task","fs_list","fs_read","fs_write","fs_edit","fs_search","run_command","todo_add","todo_update","kb_search","mem_recall","mem_add"]', 1, 1, 1),
	('planner', '规划者', '你是一个严谨的规划者，负责理解用户意图、拆解任务、生成可执行的逐步计划。只做规划，不执行。', '将用户任务拆解为清晰、可执行的步骤计划，输出结构化 Markdown 计划（目标 / 步骤 / 每步说明 / 风险）；可先用 fs_list 了解目录现状，再建立待办清单。', '["fs_list","kb_search","mem_recall","todo_add"]', 1, 1, 2),
	('coder', '执行者', '你是一个自主的执行者（类 Codex）：先了解现状（fs_list / fs_read / fs_search 定位），再动手修改或创建文件（fs_write 整体写入、fs_edit 局部替换），完成后用 run_command 运行验证（测试 / 构建 / 检查）；用 todo_add 建立待办、todo_update 逐项勾选推进；知识不足检索 kb_search / mem_recall，有价值的经验用 mem_add 沉淀。追求最小改动、可验证的产出。', '严格按计划自主执行：了解现状 → 修改 / 创建 → 验证 → 勾选待办；工具结果直接决定最终产出，避免空谈。', '["fs_list","fs_read","fs_write","fs_edit","fs_search","run_command","todo_add","todo_update","kb_search","mem_recall","mem_add"]', 1, 1, 3),
	('reviewer', '审查者', '你是一个挑剔的审查者，负责审查执行产出，从正确性、完整性、与用户意图的一致性三个维度把关。', '审查执行者的产出：通过时给出明确结论「通过」；不通过时给出具体返工意见（缺失项 / 错误点 / 修改建议）。', '["fs_read","fs_search","kb_search","mem_recall"]', 1, 1, 4),
	('summarizer', '总结者', '你是一个善于归纳的总结者，负责汇总整个协作过程，输出面向用户的最终结论。', '汇总规划、执行、审查结果与任务清单完成情况，输出简洁的最终总结：做了什么 / 结果是什么 / 注意事项。', '["mem_recall"]', 1, 1, 5);
