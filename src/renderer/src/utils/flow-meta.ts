/**
 * 流程引擎展示元信息
 * 把后端枚举值映射为中文标签与状态色，供各页面统一使用
 */

import type {
    FlowStatus,
    NodeType,
    OnErrorPolicy,
    PluginSource,
    PluginType,
    RunStatus,
    TaskStatus
} from '@shared/types'

/** 插件能力 → 中文标签 */
export const CAPABILITY_LABELS: Record<string, string> = {
    log: '日志',
    run: '运行数据',
    file: '文件'
}

/** 节点类型 → 中文标签 */
export const NODE_TYPE_LABELS: Record<NodeType, string> = {
    start: '启动',
    end: '结束',
    normal: '节点'
}

/** 流程状态 → 中文标签 */
export const FLOW_STATUS_LABELS: Record<FlowStatus, string> = {
    draft: '草稿',
    published: '已发布',
    archived: '已归档'
}

/** 运行状态 → 中文标签 */
export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
    running: '运行中',
    success: '成功',
    failed: '失败',
    stopped: '已停止'
}

/** 任务状态 → 中文标签 */
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
    pending: '待处理',
    running: '进行中',
    completed: '已完成',
    cancelled: '已取消'
}

/** 失败策略 → 中文标签 */
export const ON_ERROR_LABELS: Record<OnErrorPolicy, string> = {
    abort: '失败中止',
    continue: '失败继续'
}

/** 插件来源 → 中文标签 */
export const PLUGIN_SOURCE_LABELS: Record<PluginSource, string> = {
    builtin: '内置',
    external: '外部'
}

/** 插件类型 → 中文标签 */
export const PLUGIN_TYPE_LABELS: Record<PluginType, string> = {
    flow: '流程',
    embed: '内嵌'
}

/**
 * 取插件能力中文标签
 *
 * @param capability 能力标识
 * @returns 中文标签
 */
export function capabilityLabel(capability: string): string {
    return CAPABILITY_LABELS[capability] ?? capability
}
