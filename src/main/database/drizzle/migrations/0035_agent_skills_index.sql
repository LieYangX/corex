-- T11 Skill 包索引：agent_skills 改为索引模型（事实来源为 SKILL.md 目录）
-- DB 只保存来源 / 哈希 / 版本 / 状态 / 激活方式 / 作用域；content 保留给 legacy 包
--> statement-breakpoint
ALTER TABLE `agent_skills` ADD `source` text DEFAULT 'legacy' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_skills` ADD `content_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_skills` ADD `state` text DEFAULT 'ready' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_skills` ADD `activation` text DEFAULT 'legacy_always' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_skills` ADD `scope` text DEFAULT 'user' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_skills` ADD `base_dir` text;
--> statement-breakpoint
-- 旧技能映射：来源统一 legacy；启用 → activation legacy_always + ready，停用 → disabled（状态）
UPDATE `agent_skills`
SET `state` = CASE WHEN `enabled` = 1 THEN 'ready' ELSE 'disabled' END,
    `activation` = 'legacy_always',
    `source` = 'legacy';
