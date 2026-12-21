/**
 * 插件体系常量
 */

/**
 * 插件 API 契约主版本
 *
 * manifest 声明的 apiVersion 主版本必须与此一致，否则拒绝加载并提示更新插件。
 * 主版本递增代表不向后兼容的协议变更（如 Program API 面调整）。
 *
 * v2：插件类型收敛为 flow / embed，移除 operation / schedule / task-hook / trigger，
 * 原操作插件统一迁移为内嵌插件（带独立页面）。
 */
export const PLUGIN_API_VERSION = 2
