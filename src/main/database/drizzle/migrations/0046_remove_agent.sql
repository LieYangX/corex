-- 移除内置智能体：删除其全部数据表（会话 / 消息 / 技能 / 模型连接 / 模型目录 /
-- 运行 / 运行事件 / 附件 / 会话计划 / 提问 / 上下文检查点 / 外部 MCP 服务器）。
-- 产品形态收敛为「本地工具 + MCP 服务（供外部 AI 接入）+ 决策模型 API」，不再内置对话智能体。
-- 子表先删、主表后删，避免外键级联在删表阶段产生额外扫描。
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_run_events`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_runs`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_messages`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_session_plans`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_questions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_attachments`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_context_checkpoints`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_sessions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_models`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_legacy_model_map`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_model_connections`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_skills`;
--> statement-breakpoint
DROP TABLE IF EXISTS `external_mcp_servers`;
--> statement-breakpoint
DROP TABLE IF EXISTS `agent_roles`;
