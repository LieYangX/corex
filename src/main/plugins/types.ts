/**
 * 插件体系类型定义
 *
 * 插件默认拥有全部程序能力，能力面由 Program API（program/types.ts）提供；
 * 权限门控：manifest 声明 permissions，导入确认后对应命名空间才挂载，
 * 未授权的命名空间在上下文中不存在（访问得到 undefined 立即报错，不静默失败）。
 * log / ui / env / api / run 为基础能力恒挂载。
 * requires 为旧白名单声明，兼容保留并自动映射为权限。
 */

import type {
    OperationResult,
    PluginPageDef,
    PluginParamDef,
    PluginPermission,
    PluginType,
    PluginUiSpec,
    PresentSpec
} from '@shared/types'
import type {
    ProgramApiProxy,
    ProgramConfigApi,
    ProgramDbApi,
    ProgramEnvApi,
    ProgramFsApi,
    ProgramHttpApi,
    ProgramUiApi
} from './program/types'

/** 旧插件能力标识（兼容 requires 白名单声明，自动映射为权限） */
export type PluginCapability = 'log' | 'run' | 'file'

/** 全部旧能力标识，用于注册期静态校验 */
export const CAPABILITY_KEYS: PluginCapability[] = ['log', 'run', 'file']

/** 运行数据袋访问能力（由 RunContext 实现） */
export interface RunAccess {
    /**
     * 读取运行上下文中的值
     *
     * @param key 键名
     * @returns 存储的值
     */
    get(key: string): unknown
    /**
     * 写入运行上下文（带大小上限校验）
     *
     * @param key 键名
     * @param value 值
     */
    set(key: string, value: unknown): void
    /**
     * 删除运行上下文中的键
     *
     * @param key 键名
     */
    remove(key: string): void
    /** 启动入参 */
    readonly input: Record<string, unknown>
    /** 运行实例 ID */
    readonly instanceId: number
    /** 是否已请求停止 */
    readonly aborted: boolean
    /**
     * 写入运行日志
     *
     * @param level 日志级别
     * @param message 日志内容
     * @param pluginKey 来源插件（可空）
     */
    log(level: 'info' | 'warn' | 'error', message: string, pluginKey?: string): void
}

/** 事件载荷 */
export interface PluginEvent {
    /** 事件信息（快照内无事件 id，运行时恒为 0） */
    event: { id: number; type: 'start' | 'end' }
    /** 当前节点（版本快照内） */
    node: { key: string; name: string; type: string }
    /** 流程与版本信息 */
    flow: { id: number; name: string; versionNo: number }
    /** 运行数据袋 */
    run: RunAccess
    /** 当前绑定参数（已解析模板） */
    binding: { params: Record<string, unknown>; onError: 'abort' | 'continue' }
}

/** 插件执行结果 */
export type PluginResult = { ok: true; data?: unknown } | { ok: false; error: string }

/** 插件定义：内置与外部插件统一遵循该协议 */
export interface FlowPlugin {
    /** 唯一标识，如 builtin.mkdir / demo.copy */
    key: string
    name: string
    version: string
    description: string
    /**
     * 插件类型：flow 流程插件 / embed 内嵌插件
     * 缺省按 flow 处理（现有流程插件无需显式声明）
     */
    type?: PluginType
    /**
     * 声明的权限（请求授权）：导入确认后对应能力挂载。
     * 旧 requires 白名单声明兼容保留，加载时自动映射为权限。
     */
    permissions?: PluginPermission[]
    /** 旧能力白名单声明（兼容保留，自动映射为权限，如 file → fs:read/fs:write） */
    requires?: PluginCapability[]
    /** 插件 API 契约版本（manifest 声明，缺省 1，主版本不匹配拒绝加载） */
    apiVersion?: number
    /** 参数定义（绑定节点时前端据此动态渲染表单并校验） */
    paramsSchema?: PluginParamDef[]
    /** 单次执行超时（毫秒），缺省用全局默认 */
    timeoutMs?: number
    /**
     * 结果展示声明（插件返回结构化 data 时的展示偏好）
     *
     * 插件自己的配置由插件页面自行保存（页面 SDK 的 storage / 插件私有目录），
     * 宿主不再提供插件级固定配置的存储与编辑界面。
     */
    present?: PresentSpec
    /**
     * 内嵌插件页面入口（embed 类型专属，相对插件目录，如 page/index.html）
     *
     * 渲染层二级页面经 corex-plugin:// 协议加载该页面，页面动作经 invoke 回传插件。
     */
    page?: string
    /** 内嵌插件多页面声明（embed 类型专属，声明后宿主按此渲染页签） */
    pages?: PluginPageDef[]
    /** 内嵌插件界面声明（页头外壳 / 沉浸模式） */
    ui?: PluginUiSpec
    /**
     * 是否在程序启动时自动拉起（embed 类型专属，缺省 true）
     *
     * 置 false 时不在启动阶段调用 activate，改为首次打开插件页面时启动。
     */
    autoStart?: boolean
    /** 插件所在目录（加载器写入，页面协议按目录名定位静态资源） */
    dir?: string
    /**
     * 启动回调（embed 类型专属）：程序启动时调用一次，用于拉起插件后台服务
     *
     * @param ctx 插件上下文
     * @returns 执行结果（失败只记录日志，不阻塞主流程）
     */
    activate?(ctx: PluginContext): OperationResult | Promise<OperationResult>
    /**
     * 停止回调（embed 类型专属）：程序退出时调用一次，用于回收后台资源
     *
     * @param ctx 插件上下文
     */
    deactivate?(ctx: PluginContext): void | Promise<void>
    /**
     * 页面动作处理（embed 类型专属）：插件页面发起的每次调用
     *
     * @param payload 页面动作（action + 参数）
     * @param ctx 插件上下文
     * @returns 执行结果（data 原样回传页面）
     */
    invoke?(
        payload: PluginInvokePayload,
        ctx: PluginContext
    ): OperationResult | Promise<OperationResult>
    /**
     * 插件加载回调（注册时调用一次）
     *
     * @param ctx 插件上下文（运行数据袋不可用）
     */
    onLoad?(ctx: PluginContext): void
    /**
     * 页面打开回调（embed 类型专属）：插件页面首次挂载时调用
     *
     * @param ctx 插件上下文
     */
    onPageOpen?(ctx: PluginContext): void | Promise<void>
    /**
     * 页面关闭回调（embed 类型专属）：插件页面卸载时调用，用于释放页面级资源
     *
     * @param ctx 插件上下文
     */
    onPageClose?(ctx: PluginContext): void | Promise<void>
    /**
     * 事件处理：事件触发时被调用（流程插件）
     *
     * @param event 事件载荷
     * @param ctx 插件上下文
     * @returns 执行结果
     */
    handle?(event: PluginEvent, ctx: PluginContext): PluginResult | Promise<PluginResult>
}

// ============================================================
// 插件上下文（能力白名单裁剪）
// ============================================================

/** 日志能力 */
export interface LogApi {
    info(message: string): void
    warn(message: string): void
    error(message: string): void
}

/** 受限文件能力（仅限 data 目录内相对路径，越界路径直接拒绝） */
export interface FileApi {
    readText(relPath: string): string
    writeText(relPath: string, content: string): void
    /** 判断文件或目录是否存在 */
    exists(relPath: string): boolean
    /** 创建目录（多级路径自动创建） */
    mkdir(relPath: string): void
    /** 移动 / 重命名文件或目录（目录连同全部子文件与子目录一并移动，多级目标自动创建父目录） */
    move(relFrom: string, relTo: string): void
    /** 复制文件或目录（目录连同全部子文件与子目录一并复制，多级目标自动创建父目录） */
    copy(relFrom: string, relTo: string): void
    /** 在系统文件管理器中打开目录 */
    openDir(relPath: string): void
}

/** 插件工具注入 MCP 的能力（宿主提供，仅内嵌插件页面可开关） */
export interface PluginMcpApi {
    /**
     * 当前插件是否已把工具注入 MCP
     *
     * @returns 是否开启
     */
    isToolsEnabled(): boolean
    /**
     * 开关本插件的 MCP 工具注入（持久化 + 刷新工具缓存）
     *
     * @param enabled 是否开启
     */
    setToolsEnabled(enabled: boolean): void
    /**
     * 重新拉取本插件的工具目录并刷新 MCP 缓存（工具描述变更后调用）
     */
    refresh(): void
}

/** 插件上下文：能力面全开放，命名空间按已确认授权挂载 */
export interface PluginContext {
    /** 业务接口代理（恒开放，动态代理 API 注册表） */
    api: ProgramApiProxy
    /** 文件能力（fs:* 任一授权后挂载） */
    fs?: ProgramFsApi
    /** HTTP 能力（http 授权后挂载） */
    http?: ProgramHttpApi
    /** 程序设置能力（config 授权后挂载） */
    config?: ProgramConfigApi
    /** 数据库能力（db:read / db:write 任一授权后挂载） */
    db?: ProgramDbApi
    /** 日志（恒挂载） */
    log: LogApi
    /** UI 通知（恒挂载） */
    ui: ProgramUiApi
    /** 环境信息（恒挂载） */
    env: ProgramEnvApi
    /** 运行数据袋 */
    run: RunAccess
    /** 工具注入 MCP 的能力（内嵌插件宿主提供，未提供时插件不可开启 AI 工具） */
    mcp?: PluginMcpApi
    /** 插件私有键值存储（storage 授权后挂载，插件用它保存自己的设置） */
    storage?: PluginStorageApi
    /** 旧版文件能力字段（兼容 requires: ['file'] 的既有插件，与 fs 指向同一实现） */
    file?: FileApi
}

/** 插件执行结果（管理器返回给引擎） */
export interface ExecResult {
    status: 'success' | 'failed' | 'skipped'
    error?: string
    data?: unknown
}

/** 插件私有键值存储能力（storage 授权后挂载，按插件 key 隔离） */
export interface PluginStorageApi {
    /**
     * 读取键值
     *
     * @param key 键名
     * @returns 值（不存在返回 undefined）
     */
    get(key: string): unknown
    /**
     * 写入键值（JSON 序列化，单值上限 64KB）
     *
     * @param key 键名
     * @param value 值
     */
    set(key: string, value: unknown): void
    /**
     * 删除键值
     *
     * @param key 键名
     */
    remove(key: string): void
    /**
     * 列出全部键名
     *
     * @returns 键名列表
     */
    keys(): string[]
    /**
     * 清空本插件全部键值
     */
    clear(): void
}

/** 内嵌插件页面动作载荷（页面 → 插件） */
export interface PluginInvokePayload {
    /** 动作名（插件自定义，如 status / login / switch） */
    action: string
    /** 动作参数（页面原样透传） */
    payload: Record<string, unknown>
}
