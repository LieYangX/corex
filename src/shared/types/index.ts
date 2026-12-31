/**
 * 共享类型定义
 * 主进程与渲染进程共用，保证 IPC 通信类型安全
 */

/** 本地服务端口状态（首页展示：程序开放了哪些端口、各自做什么用） */
export interface ServicePortStatus {
    /** 服务标识 */
    key: 'mcp' | 'transfer' | 'layaApi'
    /** 服务名 */
    name: string
    /** 监听端口 */
    port: number
    /** 监听地址（127.0.0.1 = 仅本机；0.0.0.0 = 局域网可达） */
    host: string
    /** 是否正在监听 */
    running: boolean
    /** 开关是否开启（开启但未运行说明启动失败） */
    enabled: boolean
    /** 用途说明 */
    description: string
}

/** 本地模型运行状态（首页「本地模型」卡片：是否已加载 + 实际占用内存） */
export interface LocalModelRuntimeStatus {
    /** 模型标识（Laya / 知识库嵌入 / 改写 / 重排） */
    key: 'laya' | 'embed' | 'rewrite' | 'rerank'
    /** 展示名称 */
    name: string
    /** 用途说明 */
    description: string
    /** 模型文件是否已安装 */
    installed: boolean
    /** 是否正在占用内存（模型已加载 / 推理进程存活） */
    active: boolean
    /** 运行状态（ready 已加载 / loading 加载中 / stopped 未加载 / unavailable 未安装 / error 异常） */
    state: 'ready' | 'loading' | 'stopped' | 'unavailable' | 'error'
    /** 实际占用内存（字节；null = 无法测量） */
    memoryBytes: number | null
    /** 内存是否为估算值（主进程内嵌管道无法单独计量） */
    memoryEstimated: boolean
    /** 补充说明（进程形态 / 异常信息） */
    detail?: string
}

/** 应用版本信息 */
export interface AppVersions {
    /** 应用版本号（package.json version） */
    appVersion: string
    electron: string
    chrome: string
    node: string
}

/** 渲染进程错误上报数据 */
export interface ReportErrorDTO {
    /** 日志级别 */
    level: 'error' | 'warn' | 'info' | 'debug'
    /** 错误消息 */
    message: string
    /** 堆栈（可选） */
    stack?: string
    /** 错误来源（如 vue / unhandledrejection / window） */
    source: string
}

// ============================================================
// 流程引擎：定义态类型
// ============================================================

/** 流程定义状态 */
export type FlowStatus = 'draft' | 'published' | 'archived'

/** 节点类型 */
export type NodeType = 'start' | 'end' | 'normal'

/** 节点事件类型 */
export type EventType = 'start' | 'end'

/** 插件执行失败策略 */
export type OnErrorPolicy = 'abort' | 'continue'

/** 流程草稿（概要） */
export interface Flow {
    id: number
    name: string
    description: string
    status: FlowStatus
    current_version_id: number | null
    enabled: number
    created_at: string
    updated_at: string
}

/** 流程概要（列表用） */
export interface FlowSummary {
    id: number
    name: string
    description: string
    status: FlowStatus
    enabled: number
    /** 最新版本号（未发布为 0） */
    latest_version_no: number
    /** 中间节点数量 */
    node_count: number
    created_at: string
    updated_at: string
}

/** 节点（草稿） */
export interface FlowNode {
    id: number
    flow_id: number
    name: string
    node_type: NodeType
    position: number
}

/** 节点事件（草稿） */
export interface NodeEvent {
    id: number
    node_id: number
    event_type: EventType
}

/** 事件插件绑定（草稿） */
export interface EventBinding {
    id: number
    event_id: number
    plugin_key: string
    params: Record<string, unknown>
    sort_order: number
    on_error: OnErrorPolicy
    enabled: number
}

/** 节点事件详情（含事件 ID 与绑定列表，事件 ID 供绑定插件使用） */
export interface NodeEventDetail {
    event_id: number
    bindings: EventBinding[]
}

/** 节点详情（含事件与绑定） */
export interface FlowNodeDetail {
    id: number
    name: string
    node_type: NodeType
    position: number
    events: {
        start: NodeEventDetail
        end: NodeEventDetail
    }
}

/** 流程详情（草稿全树） */
export interface FlowDetail {
    id: number
    name: string
    description: string
    status: FlowStatus
    enabled: number
    nodes: FlowNodeDetail[]
}

/** 流程版本概要 */
export interface FlowVersionSummary {
    id: number
    flow_id: number
    version_no: number
    name: string
    description: string
    publish_note: string
    published_at: string
}

/** 流程版本详情（含快照 JSON） */
export interface FlowVersionDetail extends FlowVersionSummary {
    definition_json: string
}

// ============================================================
// 流程引擎：运行态类型
// ============================================================

/** 运行实例状态 */
export type RunStatus = 'running' | 'success' | 'failed' | 'stopped'

/** 运行实例 */
export interface FlowRun {
    id: number
    flow_id: number
    flow_version_id: number
    status: RunStatus
    input: Record<string, unknown>
    context: Record<string, unknown>
    started_at: string
    finished_at: string | null
}

/** 节点执行记录（基于版本快照） */
export interface NodeRun {
    id: number
    run_id: number
    node_key: string
    node_name: string
    status: string
    entered_at: string
    left_at: string | null
}

/** 插件执行日志 */
export interface RunLog {
    id: number
    run_id: number
    node_run_id: number | null
    plugin_key: string
    level: string
    message: string
    created_at: string
}

/** 运行详情（实例 + 节点记录 + 日志） */
export interface RunDetail {
    run: FlowRun
    node_runs: NodeRun[]
    logs: RunLog[]
}

// ============================================================
// 流程引擎：插件类型
// ============================================================

/** 插件来源 */
export type PluginSource = 'builtin' | 'external'

/**
 * 插件类型（开放字符串）
 *
 * 由主进程插件类型注册表（PluginTypeRegistry）动态注册，内置 flow / embed；
 * 插件管理页按注册表动态分组展示。
 */
export type PluginType = string

/**
 * 插件类型分类（决定插件在插件管理页的分组与宿主驱动方式）
 * - flow-event：流程插件，绑定流程节点事件（entryFn = handle）
 * - embedded：内嵌插件，自带操作页面并可按需拉起后台服务（entryFn = invoke）
 */
export type PluginTypeCategory = 'flow-event' | 'embedded'

/**
 * 插件类型注册项
 *
 * 每种类型 = 统一的开发流程（manifest + 入口函数 + 入参模式 + 展示契约）+ 各自的调用时机。
 * 类型可扩展：程序新增能力时注册新类型即可，插件开发流程保持一致。
 */
export interface PluginTypeDef {
    /** 类型标识（plugins 表 type 列存储） */
    id: string
    /** 中文标签：流程插件 / 内嵌插件 */
    label: string
    /** 分类（插件管理页分组 + 宿主驱动方式） */
    category: PluginTypeCategory
    /** 类型说明 */
    description: string
    /** 该类型必须实现的入口函数（'handle' | 'invoke'） */
    entryFn: string
    /**
     * 入参模式：
     * - event-binding：绑定在宿主事件上（flow）
     * - config-only：仅固定配置（embed）
     * - both：既有页面入参又有固定配置
     */
    paramsMode: 'event-binding' | 'config-only' | 'both'
    /** 支持的展示方式（结果渲染白名单） */
    presentKinds: PresentKind[]
    /** 分组排序（小的在前） */
    order?: number
    /** 是否事件驱动（非手动触发） */
    isEventDriven?: boolean
}

/**
 * 插件权限标识（声明式权限 + 导入确认）
 * 插件在 manifest 声明需要哪些权限，导入时用户确认授权后对应能力才挂载。
 */
export type PluginPermission =
    | 'fs:read'
    | 'fs:write'
    | 'fs:delete'
    | 'http'
    | 'db:read'
    | 'db:write'
    | 'config'
    | 'storage'
    | 'dialog'
    | 'clipboard'
    | 'process'
    | 'system'

/** 权限说明（导入确认弹窗 / 插件列表展示用） */
export interface PermissionInfo {
    /** 权限标识 */
    id: PluginPermission
    /** 中文名：读取文件 / 写入文件 / 网络请求 / … */
    label: string
    /** 风险等级（high 在确认弹窗中标红） */
    risk: 'low' | 'medium' | 'high'
    /** 权限说明 */
    description: string
}

/** 结果展示方式（插件只声明展示偏好，程序统一渲染） */
export type PresentKind = 'table' | 'kv' | 'list' | 'json' | 'text'

/** 结果展示声明：插件返回结构化 data 时附带的展示偏好 */
export interface PresentSpec {
    /** 展示方式 */
    kind: PresentKind
    /** 标题（可选） */
    title?: string
    /** 表格列定义（kind = table 时使用，缺省自动取首元素键） */
    columns?: Array<{ key: string; label: string; align?: 'left' | 'right' }>
}

/** 内嵌插件页面定义（多页面声明，宿主按此渲染页签） */
export interface PluginPageDef {
    /** 页面标识（页面内切换与 kit.openPage 使用） */
    id: string
    /** 页签文案 */
    label: string
    /** 页面入口（相对插件目录，如 page/detail.html） */
    entry: string
    /** 图标名（可选，宿主图标集标识） */
    icon?: string
}

/**
 * 内嵌插件界面声明
 */
export interface PluginUiSpec {
    /**
     * 宿主外壳形态：
     * - full：完整页头（默认）
     * - compact：紧凑页头（只留标题与操作）
     * - none：无页头，页面自绘全部界面
     */
    chrome?: 'full' | 'compact' | 'none'
    /** 沉浸模式（去掉外层留白与卡片包裹） */
    immersive?: boolean
}

/**
 * 插件页面请求宿主弹出的对话框
 *
 * 插件只描述「标题 + 说明 + 表单字段」，弹窗的遮罩、面板、表单渲染与校验全部由宿主负责，
 * 确认后把表单值回传给插件页面（取消时以「已取消」拒绝）。字段定义与插件参数同构（PluginParamDef）。
 */
export interface PluginDialogSpec {
    /** 弹窗标题 */
    title: string
    /** 说明文案（可选，显示在表单上方） */
    description?: string
    /** 表单字段（可选；不传则只是消息提示弹窗） */
    fields?: PluginParamDef[]
    /** 表单初始值 */
    values?: Record<string, unknown>
    /** 确认按钮文案（缺省「确定」） */
    submitText?: string
    /** 取消按钮文案（缺省「取消」；传空串则隐藏取消按钮，用于纯提示） */
    cancelText?: string
}

/** 宿主弹窗回传给插件的表单值 */
export interface PluginDialogResult {
    /** 表单值（无字段时为空对象） */
    values: Record<string, unknown>
}

/** 插件执行结果（插件动作 / 流程事件共用） */
export interface OperationResult {
    /** 是否成功 */
    ok: boolean
    /** 失败时的错误信息（ok=false 时有值） */
    error?: string
    /** 成功时返回的结构化结果（供前端展示） */
    data?: unknown
    /** 结果展示声明（缺省按 data 形态推断） */
    present?: PresentSpec
}

// ============================================================
// 插件参数体系（驱动前端动态表单 + 前后端校验）
// ============================================================

/** 插件参数类型（统一入参 schema：paramsSchema 与 configSchema 共用） */
export type PluginParamType =
    | 'string'
    | 'number'
    | 'boolean'
    | 'select'
    | 'textarea'
    | 'password'
    | 'json'
    | 'array'
    | 'map'
    | 'group'

/**
 * 插件参数定义：插件声明参数元数据，前端据此动态渲染表单并校验
 *
 * 全部插件类型（operation / flow / schedule / …）共用该 schema，入参规范化统一入口。
 */
export interface PluginParamDef {
    /** 参数键（group 内子字段用「组键.字段键」平铺访问） */
    key: string
    /** 中文标签 */
    label: string
    /** 参数类型 */
    type: PluginParamType
    /** 是否必填 */
    required?: boolean
    /** 默认值 */
    default?: unknown
    /** 输入占位提示 */
    placeholder?: string
    /** 参数说明 */
    description?: string
    /** 字符串最大长度（string / textarea / password） */
    maxLength?: number
    /** 数字最小值 */
    min?: number
    /** 数字最大值 */
    max?: number
    /** 下拉选项（type = select 时使用） */
    options?: Array<{ label: string; value: string }>
    /** 动态选项声明：从程序业务接口拉取（如 optionsFrom.channel = 'flow.list'） */
    optionsFrom?: { channel: string; valueKey: string; labelKey: string }
    /** 动态选项来源：同一表单内另一个 map 字段的键集合（如服务配置的「环境」选项取「环境类型」的键） */
    optionsFromField?: string
    /** 多行文本行数（type = textarea） */
    rows?: number
    /** 数组元素类型（type = array） */
    itemType?: 'string' | 'number'
    /** 数组元素占位（type = array） */
    itemPlaceholder?: string
    /** 数组条目中文名（「添加」按钮文案，type = array） */
    itemLabel?: string
    /** 数组长度上限（type = array） */
    maxItems?: number
    /** 映射值类型（type = map，无 valueFields 时值类型） */
    valueType?: 'string' | 'number'
    /** 映射键中文名（type = map） */
    keyLabel?: string
    /** 映射键输入占位（type = map） */
    keyPlaceholder?: string
    /** 映射键数上限（type = map） */
    maxKeys?: number
    /** 映射值对象字段组（type = map 时可选：值为简单类型时缺省，值为对象时声明子字段） */
    valueFields?: PluginParamDef[]
    /** 分组子字段（type = group，值按「组键.字段键」平铺） */
    fields?: PluginParamDef[]
    /** 条件显隐：指定键等于指定值时显示 */
    visibleWhen?: { key: string; value: unknown }
}

/** 插件参数校验错误 */
export interface PluginParamError {
    /** 出错的参数键（整体错误时为 ''） */
    key: string
    /** 中文错误信息 */
    message: string
}

// ============================================================
/** 插件概要（插件管理页） */
export interface PluginSummary {
    plugin_key: string
    name: string
    version: string
    description: string
    source: PluginSource
    /** 插件类型（flow 流程插件 / embed 内嵌插件） */
    type: PluginType
    /** 声明的能力清单 */
    requires: string[]
    /** 参数定义（绑定插件时前端据此渲染动态表单） */
    params_schema: PluginParamDef[]
    /** 是否启用 */
    enabled: boolean
    /** manifest 声明的权限（请求授权） */
    permissions: PluginPermission[]
    /** 已确认授权的权限（落库，未确认的能力不挂载） */
    approved_permissions: PluginPermission[]
    /** 插件 API 契约版本（manifest 声明，缺省 1） */
    api_version: number
    /**
     * 内嵌插件页面地址（corex-plugin:// 协议，仅 embed 类型有值）
     *
     * 由主进程按插件目录 + manifest.page 生成，渲染层直接作为 iframe src 使用。
     */
    page_url: string | null
    /** 内嵌插件多页面声明（单页面插件为空数组） */
    pages: PluginPageDef[]
    /** 内嵌插件界面声明（页头外壳 / 沉浸模式） */
    ui: PluginUiSpec
    /** 是否随程序启动自动拉起后台服务（embed 类型专属） */
    auto_start: boolean
}

/** 插件导入预览：解析 manifest 后返回给前端展示权限清单 */
export interface PluginImportPreview {
    /** 插件包源目录（确认导入时回传） */
    sourceDir: string
    /** 插件 key */
    key: string
    /** 插件名 */
    name: string
    /** 版本号 */
    version: string
    /** 描述 */
    description: string
    /** 插件类型 */
    type: PluginType
    /** API 契约版本 */
    apiVersion: number
    /** 请求的权限清单（带说明与风险等级） */
    permissions: PermissionInfo[]
    /** 是否需要用户确认（permissions 非空时为 true） */
    requiresConfirm: boolean
    /** zip 导入解压出的临时目录（取消 / 完成后回传清理；目录导入为空） */
    stagingDir?: string
}

/** 插件导入确认入参 */
export interface PluginImportConfirmDTO {
    /** 插件包源目录（preview 返回的目录） */
    sourceDir: string
    /** 用户确认授权的权限子集（未勾选的权限不授权） */
    approved: PluginPermission[]
    /** zip 导入解压出的临时目录（导入完成后主进程清理；目录导入为空） */
    stagingDir?: string
}

/** 插件动态选项解析入参（paramsSchema 的 optionsFrom 声明） */
export interface ResolvePluginOptionsDTO {
    /** 程序业务接口频道（如 'flow.list'） */
    channel: string
    /** 选项值字段 */
    valueKey: string
    /** 选项标签字段 */
    labelKey: string
}

// ============================================================
// 流程引擎：入参 DTO
// ============================================================

/** 创建流程入参 */
export interface CreateFlowDTO {
    name: string
    description?: string
}

/** 更新流程入参（字段均可选） */
export interface UpdateFlowDTO {
    name?: string
    description?: string
    enabled?: number
}

/** 新增中间节点入参 */
export interface AddNodeDTO {
    flow_id: number
    name: string
    position?: number
}

/** 更新节点入参 */
export interface UpdateNodeDTO {
    name: string
}

/** 节点排序入参 */
export interface MoveNodeDTO {
    to_position: number
}

/** 绑定插件到事件入参 */
export interface BindPluginDTO {
    event_id: number
    plugin_key: string
    params?: Record<string, unknown>
    sort_order?: number
    on_error?: OnErrorPolicy
}

/** 更新绑定入参（字段均可选） */
export interface UpdateBindingDTO {
    params?: Record<string, unknown>
    sort_order?: number
    on_error?: OnErrorPolicy
    enabled?: number
}

/** 发布流程入参 */
export interface PublishFlowDTO {
    note?: string
}

/** 回滚版本入参 */
export interface RollbackDTO {
    version_id: number
}

/** 启动运行入参 */
export interface StartRunDTO {
    flow_id: number
    version_id?: number
    input?: Record<string, unknown>
}

/** 窗口控制能力（自定义标题栏使用） */
export interface WindowAPI {
    /** 最小化窗口 */
    minimize: () => void
    /** 最大化 / 还原窗口 */
    maximize: () => void
    /** 关闭窗口 */
    close: () => void
    /** 收起窗口到系统托盘（隐藏窗口，程序继续后台运行；浏览器模式空操作） */
    hideToTray: () => void
    /** 查询窗口是否处于最大化状态 */
    isMaximized: () => Promise<boolean>
    /** 订阅最大化状态变化，返回取消订阅函数 */
    onMaximizeChange: (listener: (maximized: boolean) => void) => () => void
    /** 切换窗口全屏（F11；浏览器模式空操作） */
    toggleFullscreen: () => void
    /** 查询窗口是否处于全屏状态 */
    isFullscreen: () => Promise<boolean>
    /** 订阅全屏状态变化，返回取消订阅函数 */
    onFullscreenChange: (listener: (fullscreen: boolean) => void) => () => void
    /** 订阅托盘菜单的页面跳转请求（携带目标路由），返回取消订阅函数 */
    onNavigate: (listener: (route: string) => void) => () => void
}

/** 流程引擎桌面能力 */
export interface FlowAPI {
    list: () => Promise<FlowSummary[]>
    create: (data: CreateFlowDTO) => Promise<Flow>
    update: (id: number, data: UpdateFlowDTO) => Promise<Flow>
    delete: (id: number) => Promise<boolean>
    get: (id: number) => Promise<FlowDetail>
    node: {
        add: (data: AddNodeDTO) => Promise<FlowNode>
        update: (id: number, data: UpdateNodeDTO) => Promise<FlowNode>
        delete: (id: number) => Promise<boolean>
        move: (id: number, data: MoveNodeDTO) => Promise<boolean>
    }
    event: {
        bindPlugin: (data: BindPluginDTO) => Promise<EventBinding>
        unbindPlugin: (id: number) => Promise<boolean>
        updateBinding: (id: number, data: UpdateBindingDTO) => Promise<EventBinding>
    }
    publish: (id: number, data: PublishFlowDTO) => Promise<FlowVersionSummary>
    version: {
        list: (flowId: number) => Promise<FlowVersionSummary[]>
        get: (id: number) => Promise<FlowVersionDetail>
        rollback: (flowId: number, data: RollbackDTO) => Promise<FlowDetail>
    }
    run: {
        start: (data: StartRunDTO) => Promise<FlowRun>
        stop: (id: number) => Promise<boolean>
        delete: (id: number) => Promise<boolean>
        list: () => Promise<FlowRun[]>
        get: (id: number) => Promise<RunDetail>
    }
    /** 导出流程完整定义到 .flow 文件（主进程弹保存对话框），用户取消返回 null */
    exportFile: (flowId: number) => Promise<string | null>
    /** 从 .flow 文件导入流程完整定义（主进程弹打开对话框），用户取消返回 null */
    importFile: () => Promise<FlowSummary | null>
}

/** 插件管理桌面能力 */
export interface PluginAPI {
    list: () => Promise<PluginSummary[]>
    /** 插件类型注册表（按类型动态分组展示） */
    types: () => Promise<PluginTypeDef[]>
    enable: (key: string) => Promise<PluginSummary>
    disable: (key: string) => Promise<PluginSummary>
    reload: (key: string) => Promise<PluginSummary>
    /**
     * 导入外部插件第一步：主进程弹目录选择框并解析 manifest，返回权限预览。
     * 用户取消返回 null；确认后调用 importConfirm。
     */
    importPreview: () => Promise<PluginImportPreview | null>
    /**
     * 导入外部插件第二步：按用户确认的权限子集复制插件包并加载。
     * 未确认的权限不授权，对应能力不挂载。
     */
    importConfirm: (data: PluginImportConfirmDTO) => Promise<PluginSummary>
    /**
     * 解析插件动态选项（paramsSchema 的 optionsFrom 声明）：从程序业务接口拉取选项列表。
     */
    resolveOptions: (
        data: ResolvePluginOptionsDTO
    ) => Promise<Array<{ label: string; value: string }>>
    /**
     * 调用内嵌插件页面动作（页面 iframe 经渲染层转发至主进程插件实例）
     */
    invoke: (data: PluginInvokeDTO) => Promise<OperationResult>
    /** 内嵌插件页面打开（autoStart=false 的插件借此拉起后台服务，并触发 onPageOpen） */
    pageOpen: (key: string) => Promise<OperationResult>
    /** 内嵌插件页面关闭（触发 onPageClose 释放页面级资源） */
    pageClose: (key: string) => Promise<OperationResult>
    /**
     * 在新窗口打开内嵌插件（窗口内只显示插件内容）
     *
     * 同一插件重复打开时恢复并聚焦已有窗口；插件不可用或页面加载失败时抛错。
     */
    openWindow: (key: string) => Promise<void>
    /** 内嵌插件页面桥接能力（宿主统一能力面，按已授权权限门控） */
    bridge: (data: PluginBridgeDTO) => Promise<PluginBridgeResult>
    /**
     * 内嵌插件启停：开启时检查依赖并拉起后台服务，关闭时停止服务与隧道
     */
    /** 外部插件重新授权：覆盖写入用户勾选的权限子集（须在声明范围内） */
    grant: (key: string, approved: PluginPermission[]) => Promise<PluginSummary>
    /** 卸载外部插件：停用后台服务 + 删除记录 + 删除插件目录 */
    uninstall: (key: string) => Promise<void>
    /** 内嵌插件启停：开启时检查依赖并拉起后台服务，关闭时停止服务 */
    power: (key: string, on: boolean) => Promise<PluginPowerResult>
}

/** 内嵌插件页面桥接入参 */
export interface PluginBridgeDTO {
    /** 插件 key */
    key: string
    /** 桥接方法（命名空间.动作，如 storage.get / dialog.pickFile） */
    method: string
    /** 方法参数 */
    params?: Record<string, unknown>
}

/** 内嵌插件页面桥接结果 */
export interface PluginBridgeResult {
    /** 是否成功 */
    ok: boolean
    /** 成功时的返回值 */
    data?: unknown
    /** 失败原因 */
    error?: string
}

/** 内嵌插件启停结果 */
export interface PluginPowerResult {
    /** 启停后的插件概要（刷新卡片状态） */
    summary: PluginSummary
    /** 启停执行结果（data 为插件自述的依赖报告） */
    result: OperationResult
}

/** 内嵌插件页面调用入参 */
export interface PluginInvokeDTO {
    /** 插件 key */
    key: string
    /** 页面动作名（由插件自行约定，如 status / login / switch） */
    action: string
    /** 动作参数 */
    payload?: Record<string, unknown>
}

// ============================================================
// 文件管理（文件页签）
// ============================================================

/** 目录条目（文件 / 文件夹） */
export interface FileEntry {
    /** 条目名称（含扩展名） */
    name: string
    /** 绝对路径 */
    path: string
    /** 是否为目录 */
    is_dir: boolean
    /** 是否为可编辑文本文件（按扩展名判定） */
    is_text: boolean
    /** 文件大小（字节，目录为 0） */
    size: number
    /** 修改时间（ISO 字符串） */
    mtime: string
    /** 创建时间（ISO 字符串，文件系统不提供时省略） */
    birthtime?: string
}

/** 另存为结果 */
export interface SaveAsResult {
    /** 是否已保存（用户取消时为 false） */
    saved: boolean
    /** 保存到的路径（取消时为空串） */
    path: string
}

/** 批量移动结果（移动单个 / 多个文件或目录，部分条目可能失败） */
export interface FileMoveResult {
    /** 成功移动的条目（源路径 → 目标路径） */
    moved: { from: string; to: string }[]
    /** 移动失败的条目（源路径 + 原因，目标已存在同名 / 越界 / 移入自身等） */
    failed: { path: string; reason: string }[]
}

/** 同名冲突处理方式（移动 / 粘贴复制共用，skip 为默认：跳过该条） */
export type ConflictMode = 'skip' | 'overwrite' | 'rename'

/** 同名冲突条目信息（移动 / 粘贴前预检，弹窗选择处理方式用） */
export interface FileConflictInfo {
    /** 源条目绝对路径 */
    path: string
    /** 源条目名称（含扩展名） */
    name: string
    /** 是否为目录 */
    isDir: boolean
}

/** 批量删除结果（删除单个 / 多个文件或目录，部分条目可能失败） */
export interface FileDeleteResult {
    /** 成功删除的路径列表 */
    deleted: string[]
    /** 删除失败的条目（路径 + 原因） */
    failed: { path: string; reason: string }[]
}

/** 文本文件读取结果（含编码信息，状态栏展示 / 保存按原编码回写） */
export interface FileTextContent {
    /** 解码后的文本内容 */
    text: string
    /** 检测到的编码（utf-8 / utf-16le / utf-16be / gb18030） */
    encoding: string
    /** 是否带 BOM（保存时还原） */
    bom: boolean
}

/** 文件与其父目录的状态；父目录无法确认时返回 null。 */
export interface FileProbe {
    present: boolean
    parentId: string | null
    mtime?: string
    birthtime?: string
}

/** 文件管理桌面能力 */
export interface FileAPI {
    /** 获取程序数据目录（文件页签默认打开的根目录） */
    dataDir: () => Promise<string>
    /** 在文件管理根目录内按名称关键字搜索条目（递归，不区分大小写） */
    search: (keyword: string) => Promise<FileEntry[]>
    /** 列出目录下的条目（dir 缺省时默认数据目录） */
    list: (dir?: string) => Promise<FileEntry[]>
    /** 在指定目录下新建文件或目录（dir 缺省时默认数据目录，返回新条目） */
    create: (
        dir: string | undefined,
        name: string,
        isDir: boolean,
        content?: string
    ) => Promise<FileEntry>
    /** 读取文本文件内容（仅允许数据目录内的文本文件，自动检测编码） */
    read: (path: string) => Promise<FileTextContent>
    /** 检查文件是否存在及父目录身份，不读取文件内容。 */
    probe: (path: string) => Promise<FileProbe | null>
    /** 写入文本文件；expected 可选，磁盘不匹配该基线时返回 false，读写错误仍抛出。 */
    write: (
        path: string,
        content: string,
        encoding?: string,
        bom?: boolean,
        expected?: FileTextContent
    ) => Promise<boolean>
    /** 保存剪贴板图片并返回本地路径。 */
    saveImage: (path: string, mime: string, base64: string) => Promise<string>
    /** 将嵌入本地图片的临时 Markdown 文件复制到剪贴板。 */
    shareMarkdown: (path: string, content?: string) => Promise<void>
    /** 用系统默认应用打开文件或目录；reveal 为 true 时改为在文件管理器中定位文件。 */
    open: (path: string, reveal?: boolean) => Promise<boolean>
    /** 重命名文件或目录（仅允许改名，不允许跨目录移动） */
    rename: (path: string, newName: string) => Promise<boolean>
    /** 删除文件 / 目录（目录递归删除，支持批量，返回成功与失败条目） */
    delete: (paths: string[]) => Promise<FileDeleteResult>
    /** 批量移到系统回收站（失败时不永久删除）。 */
    trash: (paths: string[]) => Promise<FileDeleteResult>
    /**
     * 移动文件 / 目录到目标目录（支持批量，返回成功与失败条目）
     * @param opts.onConflict 同名冲突处理方式：skip 跳过（默认）/ overwrite 覆盖 / rename 保留两者
     */
    move: (
        paths: string[],
        toDir: string,
        opts?: { onConflict?: ConflictMode }
    ) => Promise<FileMoveResult>
    /** 把文件路径列表写入系统剪贴板（CF_HDROP，可粘贴到资源管理器 / 聊天窗口等外部程序） */
    copyToClipboard: (paths: string[]) => Promise<boolean>
    /**
     * 把系统剪贴板中的文件（或显式源列表）复制到目标目录（dir 缺省为根目录，返回实际复制的条目）
     * @param opts.onConflict 同名冲突处理方式：skip 跳过（默认）/ overwrite 覆盖 / rename 保留两者
     */
    paste: (
        dir: string | undefined,
        sources?: string[],
        opts?: { onConflict?: ConflictMode }
    ) => Promise<FileEntry[]>
    /** 读取系统剪贴板中的文件路径列表（粘贴前预检冲突用） */
    clipboardPaths: () => Promise<string[]>
    /** 预检一批路径移动到目标目录时的同名冲突（移动 / 粘贴前弹窗选择处理方式） */
    checkConflicts: (paths: string[], toDir: string) => Promise<FileConflictInfo[]>
    /** 分配唯一的临时缓存文件，格式切换不修改其路径 */
    createTemp: () => Promise<FileEntry>
    /** 另存为：弹出系统保存对话框写入内容（默认到文件管理根目录，取消时 saved 为 false） */
    saveAs: (
        path: string,
        content: string,
        defaultDir?: string,
        suggestedName?: string
    ) => Promise<SaveAsResult>
    /**
     * 订阅文件管理根目录内文件变化（新建 / 修改 / 删除 / 重命名，主进程防抖合并推送）
     * @param listener 变化回调（参数为变化条目的绝对路径数组）
     * @returns 取消订阅函数
     */
    onChange: (listener: (paths: string[]) => void) => () => void
}

// ============================================================
// 任务系统（工作台）：任务 = 流程的人工执行实例
// ============================================================

/** 任务状态 */
export type TaskStatus = 'pending' | 'running' | 'completed' | 'cancelled'

/** 任务轨迹动作 */
export type TaskEventAction = 'advance' | 'retreat'

/** 任务轨迹节点状态（详情页渲染节点游标用） */
export type TaskNodeStatus = 'done' | 'current' | 'upcoming'

/** 任务概要（列表用，含冗余的流程名与版本号，免二次查询） */
export interface Task {
    id: number
    title: string
    description: string
    flow_id: number
    /** 流程名（冗余） */
    flow_name: string
    flow_version_id: number
    /** 版本号（冗余） */
    version_no: number
    status: TaskStatus
    /** 当前游标在快照节点数组中的下标（0 为启动节点） */
    current_node_index: number
    /** 当前节点显示名（冗余，列表展示用） */
    current_node_name: string
    /** 父任务 ID（子任务挂到主任务下），无父任务时为 null */
    parent_task_id: number | null
    /** 父任务标题（冗余，列表/详情展示用） */
    parent_task_title: string
    /** 任务工作目录（相对文件管理根目录，创建任务时确定），无工作目录时为 null */
    workdir: string | null
    created_at: string
    updated_at: string
    completed_at: string | null
}

/** 任务轨迹事件：每次推进 / 回退记一条 */
export interface TaskEvent {
    id: number
    task_id: number
    action: TaskEventAction
    from_node_index: number
    to_node_index: number
    from_node_name: string
    to_node_name: string
    /** 推进 / 回退时填写的备注，可为空字符串（非必填） */
    remark: string
    created_at: string
}

/** 任务插件执行日志（推进节点时触发插件留痕） */
export interface TaskLog {
    id: number
    task_id: number
    task_event_id: number | null
    node_key: string
    node_name: string
    /** 触发日志的节点事件类型（start 开始事件 / end 结束事件） */
    event_type: string
    plugin_key: string
    level: string
    message: string
    created_at: string
}

/** 任务快照节点（详情页展示节点轨迹） */
export interface TaskNodeState {
    /** 在快照节点数组中的下标 */
    index: number
    node_key: string
    node_name: string
    node_type: NodeType
    state: TaskNodeStatus
}

/** 任务详情（任务 + 快照节点 + 轨迹 + 日志 + 父子任务） */
export interface TaskDetail {
    task: Task
    nodes: TaskNodeState[]
    events: TaskEvent[]
    logs: TaskLog[]
    /** 父任务（存在时非空） */
    parent_task: Task | null
    /** 子任务列表 */
    subtasks: Task[]
    /**
     * 任务累积的运行上下文（插件参数、模板数据等）
     * 工作目录不再从此回推，统一读 tasks.workdir 一等字段
     */
    context: Record<string, unknown>
}

/** 首页统计 */
export interface HomeStats {
    task_total: number
    task_pending: number
    task_running: number
    task_completed: number
    task_cancelled: number
    /** 子任务总数（parent_task_id 非空的任务数） */
    subtask_total: number
    flow_total: number
    plugin_total: number
    /** 最近任务（不含已完成，首页「最近任务」页签） */
    recent_tasks: Task[]
    /** 最近已完成的任务（首页「已完成」页签） */
    recent_completed: Task[]
    /** 最近待处理的任务（首页「待处理」页签） */
    recent_pending: Task[]
}

/** 创建任务入参 */
export interface CreateTaskDTO {
    title: string
    description?: string
    /** 关联流程 ID（取该流程最新已发布版本） */
    flow_id: number
    /** 父任务 ID（作为子任务挂到主任务下，可选） */
    parent_task_id?: number
    /** 工作目录（相对文件管理根目录的可选路径），提供时创建任务即确定并自动创建 */
    workdir?: string
}

/** 更新任务入参（字段均可选） */
export interface UpdateTaskDTO {
    title?: string
    description?: string
}

/** 推进 / 回退任务入参 */
export interface MoveTaskDTO {
    action: TaskEventAction
    /** 备注（非必填） */
    remark?: string
}

/**
 * 任务工作目录信息（文件管理标记任务归属用）
 * 取 tasks.workdir 一等字段（创建任务时确定），标记固定打在任务目录上。
 */
export interface TaskWorkdirInfo {
    /** 相对文件管理根目录的工作目录路径（如 项目A） */
    workdir: string
    /** 归属任务 ID */
    task_id: number
    /** 归属任务标题 */
    task_title: string
    /** 归属任务状态 */
    status: TaskStatus
}

/** 任务系统桌面能力 */
export interface TaskAPI {
    create: (data: CreateTaskDTO) => Promise<Task>
    update: (id: number, data: UpdateTaskDTO) => Promise<Task>
    delete: (id: number, opts?: { removeWorkdir?: boolean }) => Promise<boolean>
    list: (params?: { status?: TaskStatus; keyword?: string; flowId?: number }) => Promise<Task[]>
    get: (id: number) => Promise<TaskDetail>
    move: (id: number, data: MoveTaskDTO) => Promise<TaskDetail>
    /** 升级任务到流程最新已发布版本（游标重置到启动节点，运行上下文清空） */
    upgrade: (id: number) => Promise<TaskDetail>
    cancel: (id: number, opts?: { removeWorkdir?: boolean }) => Promise<Task>
    stats: () => Promise<HomeStats>
    /** 全部任务工作目录映射（文件管理标记任务归属） */
    workdirs: () => Promise<TaskWorkdirInfo[]>
}

// ============================================================
// 待办系统：独立轻量个人清单（不关联流程 / 任务）
// ============================================================

/** 待办状态 */
export type TodoStatus = 'pending' | 'done'

/** 待办优先级 */
export type TodoPriority = 'low' | 'medium' | 'high'

/** 待办 */
export interface Todo {
    id: number
    title: string
    description: string
    status: TodoStatus
    priority: TodoPriority
    /** 截止日期（YYYY-MM-DD，可空） */
    due_date: string | null
    created_at: string
    updated_at: string
    /** 完成时间（未完成时为 null） */
    completed_at: string | null
}

/** 创建待办入参 */
export interface CreateTodoDTO {
    title: string
    description?: string
    priority?: TodoPriority
    /** 截止日期（YYYY-MM-DD，可空） */
    due_date?: string | null
}

/** 更新待办入参（字段均可选；status 为 done 时记录完成时间） */
export interface UpdateTodoDTO {
    title?: string
    description?: string
    priority?: TodoPriority
    due_date?: string | null
    status?: TodoStatus
}

/** 首页待办统计 */
export interface TodoStats {
    /** 待办总数 */
    todo_total: number
    /** 未完成数 */
    todo_pending: number
    /** 已完成数 */
    todo_done: number
    /** 今日到期（未完成且截止日期为今天） */
    todo_due_today: number
    /** 已逾期（未完成且截止日期早于今天） */
    todo_overdue: number
    /** 最近待办（按排序规则取前若干条） */
    recent_todos: Todo[]
}

/** 待办系统桌面能力 */
export interface TodoAPI {
    create: (data: CreateTodoDTO) => Promise<Todo>
    update: (id: number, data: UpdateTodoDTO) => Promise<Todo>
    delete: (id: number) => Promise<boolean>
    list: (params?: { status?: TodoStatus; keyword?: string }) => Promise<Todo[]>
    stats: () => Promise<TodoStats>
}

// ============================================================
// 应用设置
// ============================================================

/** 编辑器自动配对设置。 */
export interface EditorPairSettings {
    brackets: boolean
    quotes: boolean
    chinese: boolean
}

/** 应用设置快照。 */
export interface AppSettings {
    /** 是否在登录电脑后自动启动（以系统自启状态为准） */
    openAtLogin: boolean
    /** 当前系统及安装方式是否支持设置开机自启 */
    openAtLoginSupported: boolean
    /** 文件管理 / 插件访问根目录（绝对路径） */
    fileRoot: string
    /** 程序数据目录（数据库 / 日志 / 插件存放处，仅供展示） */
    dataDir: string
    /** 默认文件根目录（data/corex） */
    defaultFileRoot: string
    /** 是否开启文件版本控制（用 git 管理文件根目录，开启时自动初始化） */
    versionControl: boolean
    /** 文件管理目录是否显示以 . 开头的隐藏文件（默认不显示） */
    showHiddenFiles: boolean
    /** 是否自动保存文件（开启后隐藏保存按钮，按 5 分钟间隔 / 窗口失焦自动保存变更） */
    autoSave: boolean
    /** 文件标签较多时是否换行显示 */
    wrapFileTabs: boolean
    /** 是否启用界面动效（弹窗弹出 / 关闭动画等；关闭后界面直接切换，默认开启） */
    motionEnabled: boolean
    /** 编辑器字体大小（像素，10~22，默认 13） */
    editorFontSize: number
    /** 编辑器输入时自动配对的字符类别。 */
    editorPairs: EditorPairSettings
    /** 全局字体族名（空字符串 = 跟随默认字体栈；仅影响界面，编辑器固定 Maple Mono CN） */
    fontFamily: string
    /** 是否自动维护知识库（开启后文件变更自动完成文档转换与向量化） */
    kbAutoMaintain: boolean
    /** 知识库本地模型空闲卸载分钟数（嵌入 / 改写 / 重排共用，0 = 常驻不卸载） */
    kbIdleUnloadMin: number
    /** 知识库检索增强参数（改写触发 / 向量阈值 / RRF / 三因子权重 / 半衰期等） */
    kbRetrievalConfig: KbRetrievalConfig
    /** 是否启用 AI 记忆（默认开启；关闭后记忆页隐藏、MCP 记忆工具返回不可用） */
    aiMemoryEnabled: boolean
    /** 是否自动维护记忆（定时清理过期 / LRU 冷落 + 相似合并，默认开启） */
    memoryAutoMaintain: boolean
    /** 记忆相似合并阈值（余弦 0~1，默认 0.85） */
    memoryMergeThreshold: number
    /** 是否启用 MCP 服务（外部 AI 工具接入：opencode / Claude Code / Codex，默认开启） */
    mcpEnabled: boolean
    /** 是否启用 Laya 模型 API（本地推理服务，默认关闭；开启后外部程序可经 HTTP 调用） */
    layaApiEnabled: boolean
    /** 局域网传输设置（手机 ↔ 电脑 互传，服务默认关闭，手动开启） */
    transfer: TransferSettings
    /** 浏览器操作设置（智能体设置 → 浏览器 tab；总开关关闭时工具不注入） */
    browser: BrowserSettings
}

/** MCP 服务信息（MCP 管理页接入引导用） */
export interface McpInfo {
    /** 是否启用 */
    enabled: boolean
    /** 服务地址（客户端 mcp 配置的 url） */
    url: string
    /** 监听端口 */
    port: number
    /** 访问令牌（Authorization: Bearer <token>） */
    token: string
    /** AI 工作协议文件路径（data/mcp-prompt.md，供手动复制到客户端提示词） */
    promptPath: string
}

/** 记忆设置补丁（字段缺省保持原值） */
export interface MemorySettingsPatch {
    enabled?: boolean
    autoMaintain?: boolean
    mergeThreshold?: number
}

/** 系统字体桌面能力 */
export interface FontsAPI {
    /** 列出系统已安装字体族名（设置页「全局字体」选择用） */
    list: () => Promise<string[]>
}

/** 应用设置桌面能力 */
export interface SettingsAPI {
    /** 读取应用设置 */
    get: () => Promise<AppSettings>
    /** 开启 / 关闭登录电脑后自动启动 */
    setOpenAtLogin: (enabled: boolean) => Promise<AppSettings>
    /** 设置文件管理根目录（目标目录不存在时自动创建） */
    setFileRoot: (path: string) => Promise<AppSettings>
    /** 恢复默认文件根目录（data/corex） */
    resetFileRoot: () => Promise<AppSettings>
    /** 弹出系统目录选择对话框，用户取消时返回 null */
    chooseDir: () => Promise<string | null>
    /** 开启 / 关闭文件版本控制（开启时校验 git 并初始化根目录；关闭时移除 .git） */
    setVersionControl: (enabled: boolean) => Promise<AppSettings>
    /** 设置文件管理目录是否显示以 . 开头的隐藏文件 */
    setShowHiddenFiles: (enabled: boolean) => Promise<AppSettings>
    /** 设置文件页签是否自动保存变更 */
    setAutoSave: (enabled: boolean) => Promise<AppSettings>
    /** 设置文件标签栏是否换行 */
    setWrapFileTabs: (enabled: boolean) => Promise<AppSettings>
    /** 开启 / 关闭界面动效（弹窗弹出关闭动画等，关闭后界面直接切换） */
    setMotionEnabled: (enabled: boolean) => Promise<AppSettings>
    /** 设置编辑器字体大小（像素，越界值钳制到 10~22） */
    setEditorFontSize: (size: number) => Promise<AppSettings>
    setEditorPairs: (options: EditorPairSettings) => Promise<AppSettings>
    /** 设置全局字体族名（空字符串 = 恢复默认字体栈，仅影响界面字体） */
    setFontFamily: (family: string) => Promise<AppSettings>
    /** 开启 / 关闭知识库自动维护（开启后文件变更自动转换与向量化） */
    setKbAutoMaintain: (enabled: boolean) => Promise<AppSettings>
    /** 设置知识库本地模型空闲卸载分钟数（嵌入 / 改写 / 重排共用，0 = 常驻不卸载） */
    setKbIdleUnload: (minutes: number) => Promise<AppSettings>
    /** 开启 / 关闭智能检索（模型重排）：开启加载 bge-reranker 模型（约 2GB 内存），关闭跳过模型打分 */
    setSmartRetrieval: (enabled: boolean) => Promise<AppSettings>
    /** 读取智能检索两个本地模型的状态（就绪 / 安装目录 / 是否随包内置） */
    kbModelStatus: () => Promise<KbLocalModelsStatus>
    /** 安装本地模型（缺省弹系统对话框选择 zip；用户取消返回 null；两个模型都就绪才允许开启智能检索） */
    installKbModel: (model: KbLocalModelKey, zipPath?: string) => Promise<KbLocalModelStatus | null>
    /** 卸载本地模型（删除用户安装副本；随包内置的不可删，抛错提示） */
    removeKbModel: (model: KbLocalModelKey) => Promise<KbLocalModelStatus>
    /** 设置 AI 记忆（启用开关 / 自动维护开关 / 相似合并阈值），返回更新后的设置 */
    setMemorySettings: (patch: MemorySettingsPatch) => Promise<AppSettings>
    /** 更新知识库检索参数（越界值整体拒绝，返回最新设置） */
    setKbRetrievalConfig: (config: KbRetrievalConfig) => Promise<AppSettings>
}

/** MCP 服务桌面能力 */
export interface McpAPI {
    /** 获取 MCP 服务信息（地址 / 令牌 / 协议文件路径，MCP 管理页接入引导用） */
    info: () => Promise<McpInfo>
    /** 启用 / 关闭 MCP 服务（关闭时停止监听，内置智能体同时停止注入 MCP 工具） */
    setEnabled: (enabled: boolean) => Promise<AppSettings>
}

// ============================================================
// 文件版本控制（git）
// ============================================================

/** 版本记录（一次提交） */
export interface GitVersion {
    /** 完整提交哈希 */
    hash: string
    /** 短哈希（7 位） */
    shortHash: string
    /** 提交说明 */
    subject: string
    /** 提交时间（ISO 字符串） */
    timestamp: string
    /** 是否为当前 HEAD 版本 */
    isHead: boolean
}

/** 版本控制状态 */
export interface GitStatus {
    /** 是否已初始化版本库（.git 存在且可用） */
    initialized: boolean
    /** 工作区是否有未提交更改 */
    dirty: boolean
    /** 变更条目列表（git status --porcelain 原始行，如 " M a.txt" / "?? b.txt"） */
    changes: string[]
    /** 提交总数 */
    commitCount: number
    /** 当前 HEAD 短哈希（无提交时为空串） */
    headHash: string
}

/** 文件版本控制桌面能力 */
export interface GitAPI {
    /** 查询版本控制状态（版本控制关闭或未初始化时返回未初始化状态） */
    status: () => Promise<GitStatus>
    /** 提交文件根目录内的全部更改（自动 git add -A） */
    commit: (message: string) => Promise<GitStatus>
    /** 查看版本历史（新 → 旧） */
    log: () => Promise<GitVersion[]>
    /** 回退到指定版本（工作区与后续提交一并重置为该版本） */
    rollback: (hash: string) => Promise<GitStatus>
    /** 读取任意目录当前 git 分支名（非 git 仓库返回 null） */
    currentBranch: (dir: string) => Promise<string | null>
}

// ============================================================
// 知识库：文件向量化 + 语义检索
// ============================================================

/** 文本文件索引状态 */
export type KbFileStatus = 'not_indexed' | 'indexed' | 'stale' | 'skipped'

/**
 * 索引范围：full 全文索引 / meta 仅元信息与结构摘要
 *
 * 表格数据（csv / tsv / Excel 产物 / 表格行占比高的 Markdown）与超大文件
 * 只索引文件名、路径与表结构 / 章节标题，正文不入库——这类内容逐行切块
 * 既占内存又几乎没有检索价值。
 */
export type KbIndexMode = 'full' | 'meta'

/** 知识库扫描到的文件（含向量化状态，列表展示用） */
export interface KbFile {
    /** 文件名（含扩展名） */
    name: string
    /** 文件绝对路径 */
    path: string
    /** 文件大小（字节） */
    size: number
    /** 文件修改时间（ISO 字符串） */
    mtime: string
    /** 向量化状态：not_indexed 未索引 / indexed 已索引 / stale 已过期（文件被改）/ skipped 已跳过 */
    status: KbFileStatus
    /** 已向量化的块数（未索引 / 已跳过为 0） */
    chunk_count: number
    /** 索引范围：full 全文 / meta 仅元信息与摘要（表格数据、超大文件） */
    index_mode: KbIndexMode
    /** 跳过原因（status = skipped 时有值，如「向量化失败：…」，悬停展示用） */
    skip_reason?: string
}

/** 单个文件向量化结果 */
export interface KbVectorizeItem {
    /** 文件绝对路径 */
    path: string
    /** 是否成功 */
    ok: boolean
    /** 失败原因（ok = false 时存在） */
    error?: string
    /** 成功时生成的文本块数量 */
    chunks?: number
}

/** 向量化批量结果 */
export interface KbVectorizeResult {
    /** 本次处理文件总数 */
    total: number
    /** 成功数 */
    ok: number
    /** 失败数 */
    failed: number
    items: KbVectorizeItem[]
}

/** 重建知识库索引结果（清空全部索引后按当前规则重新向量化） */
export interface KbRebuildResult {
    /** 被清空索引的文件数 */
    cleared: number
    /** 重新处理文件总数 */
    total: number
    /** 成功数 */
    ok: number
    /** 失败数 */
    failed: number
}

/** 语义检索命中片段 */
/** 检索模式：hybrid 混合（语义 + 关键词）/ semantic 纯语义 / keyword 纯关键词 */
export type KbSearchMode = 'hybrid' | 'semantic' | 'keyword'
/** 结果展示粒度：content 内容片段 / file 文件级 */
export type KbDisplayMode = 'content' | 'file'
/** 混合检索命中来源标记 */
export type KbMatchType = 'semantic' | 'keyword' | 'both'

export interface KbSearchHit {
    /** 命中块所属文件绝对路径 */
    file_path: string
    /** 文件名（含扩展名，展示用） */
    file_name: string
    /** 文本块在文件内的序号 */
    chunk_index: number
    /** 命中块文本内容 */
    chunk_text: string
    /** 相关度（0~1，展示分 = 排序主键：智能检索生效为语义展开分，降级 / 无重排为结果集归一化相关度） */
    score: number
    /** 混合检索时的命中来源（semantic 语义 / keyword 关键词 / both 双路命中；仅 hybrid 模式返回） */
    match_type?: KbMatchType
    /** 是否由文件元信息锚点召回（文件名/路径/目录匹配，内容为该文件最相关正文块） */
    meta_hit?: boolean
    /** 语义展开分（0~1，logit min-max 展开，排序主键；智能检索生效时有值，否则为 RRF 分归一化 α 项） */
    rerank_score?: number
    /** 绝对置信度（0~1，交叉编码器 sigmoid 原始分；智能检索生效时有值）——跨查询可比，低值 = 可能误召回 */
    relevance?: number
    /** 三因子时间因子分（0~1，重排启用时返回，调试观察用） */
    time_score?: number
    /** 三因子点击因子分（0~1，重排启用时返回，调试观察用） */
    click_score?: number
    /** 所属父段（section）序号（Parent-Child 分层，新索引命中时返回） */
    section_index?: number
    /** 父段标题（有 parent 且带标题时返回） */
    section_title?: string
    /** 命中 child 文本（parent 聚合返回时的高亮片段） */
    highlight?: string
}

/** 文件级检索命中（按文件聚合，取该文件各块最高分） */
export interface KbFileSearchHit {
    /** 文件绝对路径 */
    file_path: string
    /** 文件名（含扩展名，展示用） */
    file_name: string
    /** 该文件与查询的相关度（0~1，展示分 = 排序主键：智能检索生效为语义展开分，降级 / 无重排为归一化相关度） */
    score: number
    /** 是否由文件元信息锚点召回（文件名/路径/目录匹配） */
    meta_hit?: boolean
    /** 混合检索命中来源标记（semantic 语义 / keyword 关键词 / both 双路命中；仅 hybrid 模式返回） */
    match_type?: KbMatchType
    /** 代表块片段（该文件与查询最相关的正文片段，file 粒度下供 AI 判断是否值得打开） */
    preview?: string
    /** 代表块序号（preview 对应块，file 粒度下返回） */
    chunk_index?: number
    /** 语义展开分（0~1，logit min-max 展开，排序主键；智能检索生效时有值，否则为 RRF 分归一化 α 项） */
    rerank_score?: number
    /** 绝对置信度（0~1，交叉编码器 sigmoid 原始分；智能检索生效时有值） */
    relevance?: number
    /** 三因子时间因子分（0~1，重排启用时返回，调试观察用） */
    time_score?: number
    /** 三因子点击因子分（0~1，重排启用时返回，调试观察用） */
    click_score?: number
}

/** 查询改写元信息（改写启用时返回） */
export interface KbRewriteMeta {
    /** 改写来源：model 模型 / rules 规则词典 / raw 未改写（未触发或全部被相关性校验弃用） */
    source: 'model' | 'rules' | 'raw'
    /** 改写模型名（模型来源时有值，规则 / 未改写为 null） */
    model: string | null
    /** 改写耗时（毫秒） */
    took_ms: number
    /** 是否执行了改写相关性校验 */
    validated: boolean
    /** 被相关性校验弃用的改写查询数 */
    dropped: number
}

/** 重排元信息（重排环节启用时返回） */
export interface KbRerankMeta {
    /** 是否使用智能检索（true：经 bge-reranker 模型打分作为 α 相关度；false：开关关闭 / 模型缺失或超时，未使用智能检索） */
    enabled: boolean
    /** 智能检索模型名（模型打分生效时有值，否则为 null） */
    model: string | null
    /** 参与重排处理的候选数 */
    candidates: number
    /** 重排耗时（毫秒） */
    took_ms: number
    /** 语义带数（智能检索生效时返回，分带诊断用） */
    bandCount?: number
    /** 最大带内语义跨度（智能检索生效时返回，接近 0 正常 / 接近 1 说明分带退化） */
    bandSpread?: number
}

/** 检索结果缓存命中标记 */
export interface KbCacheMeta {
    /** 是否命中缓存（命中时零计算直接返回） */
    hit: boolean
    /** 是否语义近似命中（新查询与缓存 query 向量余弦 ≥ 阈值，UI 显示「近似命中」） */
    semantic?: boolean
    /** 本次检索耗时（毫秒，缓存命中时为读取耗时） */
    took_ms: number
}

/** 检索链路 trace 记录（可观测：每层耗时 / 召回数 / 降级原因，开关 traceEnabled 控制） */
export interface KbTrace {
    /** 各环节耗时（cache / rewrite / recall / fuse / rerank / assemble） */
    steps: Array<{ name: string; took_ms: number }>
    /** 召回统计：过滤前后候选数 */
    routes: {
        keyword: number
        vector: number
        keywordFiltered: number
        vectorFiltered: number
    }
    /** 分带诊断（智能检索生效时） */
    fusion?: { bandCount: number; bandSpread: number }
    /** 降级原因列表（非空时 UI 显示黄点提示，如 vector-fallback / rerank-timeout） */
    degraded: string[]
}

/** 上下文组装统计（display=content 时返回，为 Chat RAG 备料） */
export interface KbContextMeta {
    /** 上下文总 token 估算 */
    tokens: number
    /** 返回的父段（parent）数量 */
    parents: number
}

/** 知识库检索结果（mode 决定检索方式，display 决定 hits 结构） */
export interface KbSearchResult {
    /** 查询文本 */
    query: string
    /** 检索模式 */
    mode: KbSearchMode
    /** 结果展示粒度 */
    display: KbDisplayMode
    /** 命中列表（display = content 为片段，display = file 为文件） */
    hits: KbSearchHit[] | KbFileSearchHit[]
    /** 改写元信息（改写环节启用时返回） */
    rewrite?: KbRewriteMeta
    /** 重排元信息（重排环节启用时返回） */
    rerank?: KbRerankMeta
    /** 缓存命中标记 */
    cache?: KbCacheMeta
    /** 全链路 trace（traceEnabled 开启时返回，调试面板 / 日志用） */
    trace?: KbTrace
    /** 上下文组装统计（display=content 时返回） */
    context?: KbContextMeta
}

/** 相似文件推荐结果 */
export interface KbSimilarResult {
    /** 相似文件绝对路径 */
    path: string
    /** 文件名 */
    file_name: string
    /** 与目标文件的语义相似度 */
    score: number
}

/**
 * 文档转换状态：not_converted 未转换 / converted 已转换 / stale 已过期（源文档被修改或产物 md 丢失，需重新转换）
 * / failed 转换失败（自动维护不再重试，源文件修改后自动失效，手动可强制重试）
 */
export type KbConvertStatus = 'not_converted' | 'converted' | 'stale' | 'failed'

/** 文档转换扫描到的可转换文件（含转换状态，列表展示用） */
export interface KbConvertFile {
    /** 文件名（含扩展名） */
    name: string
    /** 文件绝对路径 */
    path: string
    /** 文件大小（字节） */
    size: number
    /** 文件当前修改时间（ISO 字符串） */
    mtime: string
    /** 原始扩展名（.docx / .xlsx） */
    source_ext: string
    /**
     * 转换状态：not_converted 未转换 / converted 已转换 / stale 已过期
     * （源文档被修改或产物 md 丢失，需重新转换）/ failed 转换失败（自动维护不再重试）
     */
    status: KbConvertStatus
    /** 转换产物 Markdown 的绝对路径（已转换 / 已过期时存在） */
    md_path: string
    /** 上次转换时的源文档修改时间（未转换过为空串，用于检测源文档被修改需重新转换） */
    source_mtime: string
    /** 转换失败原因（status = failed 时有值） */
    error?: string
}

/** 知识库文件列表分页结果（滚动分页：列表只按页取，避免一次渲染上千条卡片） */
export interface KbFilePage {
    /** 当前页文件（已按列表展示顺序排序：待处理在前，同组按路径升序） */
    items: KbFile[]
    /** 文件总数（全部页合计） */
    total: number
    /** 全部待向量化（未索引 / 过期）文件路径：供「全选」使用，不受分页影响 */
    actionable_paths: string[]
}

/** 知识库概览：文件列表首页 + 统计（同一次目录扫描产出，避免重复遍历文件根目录） */
export interface KbOverview extends KbFilePage {
    /** 统计概览 */
    stats: KbStats
}

/** 可转换文档分页结果 */
export interface KbConvertPage {
    /** 当前页文档（已按列表展示顺序排序：待转换在前，同组按路径升序） */
    items: KbConvertFile[]
    /** 文档总数（全部页合计） */
    total: number
    /** 全部待转换（未转换 / 需重新转换）文档路径：供「全选」使用 */
    actionable_paths: string[]
}

/**
 * 被标记为「跳过」的文件（无法向量化，自动维护与手动处理都不再重复尝试）
 *
 * 两类来源：超出单文件大小上限、向量化过程抛错（读取失败 / 嵌入失败等）。
 * 文件被修改（mtime 变化）后回到「已过期」重新评估，或在「跳过文件」页点重新尝试。
 */
export interface KbSkippedFile {
    /** 文件名（含扩展名） */
    name: string
    /** 文件绝对路径 */
    path: string
    /** 文件大小（字节） */
    size: number
    /** 标记跳过时的文件修改时间（ISO 字符串） */
    mtime: string
    /** 跳过原因（超过大小上限 / 向量化失败的具体错误） */
    reason: string
}

/** 单个文档转换结果 */
export interface KbConvertItem {
    /** 文件绝对路径 */
    path: string
    /** 是否成功 */
    ok: boolean
    /** 失败原因（ok = false 时存在） */
    error?: string
    /** 成功时生成 md 文件的绝对路径 */
    md_path?: string
}

/** 文档转换批量结果 */
export interface KbConvertResult {
    /** 本次处理文件总数 */
    total: number
    /** 成功数 */
    ok: number
    /** 失败数 */
    failed: number
    items: KbConvertItem[]
}

/** 「原始文档 ↔ 产物 Markdown」转换关联（文件目录标记 / 过滤用） */
export interface KbDocLink {
    /** 原始文档绝对路径（.doc / .docx / .xls / .xlsx） */
    source_path: string
    /** 转换产物 Markdown 的绝对路径 */
    md_path: string
    /** 原始文档扩展名（小写，'.docx' / '.xlsx'） */
    source_ext: string
    /** 最后一次转换时间 */
    converted_at: string | null
}

/** 知识库模型状态 */
export interface KbModelStatus {
    /** 嵌入模型名 */
    model_name: string
    /** 向量维度 */
    dimension: number
    /** 本地模型是否就绪（文件存在） */
    ready: boolean
    /** 模型目录路径（展示用） */
    model_path: string
}

/** RAG 模型状态概要（改写 / 重排，与嵌入模型同源） */
export interface KbRagModelStatus {
    /** 模型名 */
    name: string
    /** 本地模型是否就绪（文件存在） */
    ready: boolean
    /** 是否启用（智能检索开关开启且模型就绪；关闭时模型不加载，省内存） */
    enabled: boolean
    /** 模型目录路径（展示用） */
    model_path: string
}

/** 知识库统计概览 */
export interface KbStats extends KbModelStatus {
    /** 改写模型状态（RAG：flan-t5-small q8） */
    rewrite_model: KbRagModelStatus
    /** 重排模型状态（RAG：bge-reranker-base q8） */
    rerank_model: KbRagModelStatus
    /** 知识库根目录绝对路径（= 文件管理根目录，kb_search 命中的 file_path 都在此树下） */
    file_root: string
    /** 智能检索可用性提示（模型就绪但开关关闭 / 模型缺失等待处理状态，空则不返回） */
    retrieval_hint?: string
    /** 扫描到的文本文件总数 */
    file_total: number
    /** 已向量化文件数 */
    indexed: number
    /** 已过期（文件被修改未重建索引）文件数 */
    stale: number
    /** 未向量化文件数 */
    not_indexed: number
    /** 已跳过（向量化失败，自动维护不再重复评估）文件数 */
    skipped: number
    /** 仅索引元信息与摘要的文件数（表格数据 / 超大文件，正文未入库） */
    meta_only: number
    /** 总向量块数 */
    vector_total: number
    /** 索引占用字节数（向量 + 分块文本 + 父段文本，即知识库在数据库中的有效占用） */
    index_bytes: number
    /** 索引占用中向量（Float32 BLOB）的字节数 */
    vector_bytes: number
    /** 索引占用中文本（分块 + 父段）的字节数 */
    text_bytes: number
    /** 知识库根目录下文本文件总大小（字节，原文体积，非索引占用） */
    source_bytes: number
}

/** 命中区间（相对展示行文本的字符下标，供前端高亮） */
export interface KbGrepSpan {
    /** 起始下标（含） */
    start: number
    /** 结束下标（不含） */
    end: number
}

/** 文件内容匹配的单行命中 */
export interface KbGrepLine {
    /** 行号（1 起） */
    line: number
    /** 行文本（超长时截断，spans 已按截断后的文本重新对齐） */
    text: string
    /** 命中区间列表（同一行可多处命中） */
    spans: KbGrepSpan[]
}

/**
 * 文件内容匹配的单文件命中（类 IDE Find in Files）
 *
 * fileNameOnly 模式下只匹配文件名 / 相对路径，matches 为空、match_count 计 1。
 */
export interface KbGrepFile {
    /** 文件名（含扩展名） */
    name: string
    /** 文件绝对路径 */
    path: string
    /** 相对知识库根目录的路径（正斜杠，展示用） */
    relative: string
    /** 文件大小（字节） */
    size: number
    /** 文件修改时间（ISO 字符串） */
    mtime: string
    /** 命中行（达到单文件上限时只含前若干条） */
    matches: KbGrepLine[]
    /** 该文件命中行数（可能大于 matches.length，达上限时为实际命中数） */
    match_count: number
    /** 该文件命中是否被截断（命中行数超过单文件上限） */
    truncated: boolean
}

/**
 * 文件内容匹配查询选项
 *
 * 直接扫描原文匹配，不经过向量索引：未索引、仅元信息、已跳过的文件同样能搜到。
 */
export interface KbGrepOptions {
    /** 关键词或正则源码 */
    query: string
    /** 按正则匹配（非法正则抛错） */
    useRegex?: boolean
    /** 区分大小写（默认忽略大小写） */
    caseSensitive?: boolean
    /** 全词匹配（英文按单词边界，中文等同子串） */
    wholeWord?: boolean
    /** 只匹配文件名 / 相对路径，不读文件内容 */
    fileNameOnly?: boolean
}

/** 文件内容匹配结果 */
export interface KbGrepResult {
    /** 查询文本 */
    query: string
    /** 命中文件（按路径升序） */
    files: KbGrepFile[]
    /** 命中文件数 */
    file_count: number
    /** 命中行数合计 */
    match_count: number
    /** 实际读取内容的文件数 */
    scanned_files: number
    /** 实际读取的字节数 */
    scanned_bytes: number
    /** 因超过单文件大小上限被跳过的文件数 */
    skipped_large: number
    /** 是否达到结果 / 扫描上限（结果不完整） */
    truncated: boolean
    /** 耗时（毫秒） */
    took_ms: number
}

/** 知识库维护阶段（转换 / 向量化 / 清空索引） */
export type KbMaintainPhase = 'convert' | 'vectorize' | 'clear'

/** 知识库维护单轮汇总（一次扫描 + 转换 + 向量化结束后上报） */
export interface KbMaintainResult {
    /** 本轮成功转换的文档数 */
    converted: number
    /** 本轮成功向量化的文件数 */
    vectorized: number
    /** 本轮跳过的文件数（无法向量化等） */
    skipped: number
    /** 本轮失败的文件数 */
    failed: number
    /** 本轮清除的文件数（清空索引时使用） */
    cleared?: number
    /** 首条失败原因（有失败时存在） */
    error?: string
}

/** 知识库自动维护进度事件（主进程经 IPC / SSE 推送给渲染层，手动操作同样复用） */
export interface KbMaintainEvent {
    /** 是否正在运行（false 表示本轮维护已结束） */
    running: boolean
    /** 进度条标题（如「知识库自动维护」/「手动向量化」/「文档转换」，缺省为知识库自动维护） */
    title?: string
    /** 当前阶段（转换 / 向量化，running=false 时无） */
    phase?: KbMaintainPhase
    /** 当前阶段已完成文件数 */
    done?: number
    /** 当前阶段待处理文件总数 */
    total?: number
    /** 正在处理的文件名（展示用） */
    current?: string
    /** 本轮维护汇总（running=false 时有值） */
    result?: KbMaintainResult
}

// ============================================================
// AI 记忆：跨会话长期记忆（复用向量引擎，与知识库平级）
// ============================================================

/** 记忆类型：fact 事实 / preference 偏好 / knowledge 经验 / task_state 任务状态 / episode 交互摘要 / reminder 提醒 */
export type MemoryType = 'fact' | 'preference' | 'knowledge' | 'task_state' | 'episode' | 'reminder'

/** 记忆来源：manual 手动 / ai AI 写入 / task 任务 / flow 流程 / kb 知识库 */
export type MemorySource = 'manual' | 'ai' | 'task' | 'flow' | 'kb'

/** 记忆生命周期状态：active 生效 / forgotten 已遗忘（软删，不参与召回） */
export type MemoryStatus = 'active' | 'forgotten'

/** AI 记忆本体 */
export interface AiMemory {
    /** 记忆 id */
    id: number
    /** 记忆类型 */
    type: MemoryType
    /** 记忆内容（一条一个原子事实） */
    content: string
    /** 重要度 1-10 */
    importance: number
    /** 临时记忆过期时长（小时），永久记忆为 null */
    ttl_hours: number | null
    /** 具体过期时间（ISO 字符串，永久记忆为 null） */
    expires_at: string | null
    /** 来源 */
    source: MemorySource
    /** 来源对象 id（任务 / 流程等，可空） */
    source_id: string | null
    /** 关联知识库文件路径（可空） */
    link_path: string | null
    /** 适用项目标识，空串为全局，null 为未指定 */
    project_key: string | null
    /** 被召回次数 */
    access_count: number
    /** 上次被召回时间 */
    last_access_at: string | null
    /** 生命周期状态 */
    status: MemoryStatus
    /** 是否已过期（当前时间已过 expires_at，展示用） */
    expired: boolean
    created_at: string
    updated_at: string
}

/** 记忆召回命中（带分数分解，可观测） */
export interface MemoryHit {
    /** 命中的记忆本体 */
    memory: AiMemory
    /** 最终分（融合 × 加权后，仅用于排序：跨查询不可比） */
    final: number
    /** 相关度（0~1，跨查询可比的绝对相关度：向量余弦，关键词命中取固定证据分）——按此分做断层截断 */
    relevance: number
    /** 得分分解（调参 / 排查「为什么排前面」用） */
    scoreBreakdown: {
        /** 向量路相似度（0~1，未命中为 0） */
        semantic: number
        /** 关键词路 BM25 分（未命中为 0） */
        keyword: number
        /** RRF 融合归一化分（0~1） */
        fused: number
        /** 相关度（0~1，= 语义余弦 / 关键词固定证据分，跨查询可比） */
        relevance: number
        /** 重要度加权（importance/10） */
        importance: number
        /** 时间衰减（0~1，永久记忆半衰期衰减 / 临时记忆线性衰减） */
        decay: number
        /** 近期活跃加成（≥1） */
        recency: number
    }
}

/** 记忆统计概览 */
export interface MemoryStats {
    /** 记忆总数（含已遗忘） */
    total: number
    /** 生效中 */
    active: number
    /** 已遗忘（软删） */
    forgotten: number
    /** 已过期（生效中但 expires_at 已过） */
    expired: number
    /** 按类型分布（type → 条数） */
    byType: Record<string, number>
    /** 关联知识库文件的记忆数（link_path 非空） */
    linked: number
}

/** 记忆列表筛选条件 */
export interface MemoryListFilter {
    type?: MemoryType
    status?: MemoryStatus
    /** 关键字（命中内容，LIKE 模糊匹配） */
    keyword?: string
    /** 只看某来源对象（source_id） */
    sourceId?: string
    /** 指定项目时同时包含明确标记为全局的记忆 */
    projectKey?: string
}

/** 记忆管理页类型筛选选项 */
export const MEMORY_TYPE_LABELS: Record<MemoryType, string> = {
    fact: '事实',
    preference: '偏好',
    knowledge: '经验',
    task_state: '任务状态',
    episode: '交互摘要',
    reminder: '提醒'
}
/** 智能检索本地模型键（改写 / 重排） */
export type KbLocalModelKey = 'rewrite' | 'rerank'

/** 单个本地模型状态（设置页安装弹窗：就绪与否、安装目录、是否随包内置） */
export interface KbLocalModelStatus {
    key: KbLocalModelKey
    /** 展示名（功能名，不含技术模型名） */
    label: string
    /** 分发压缩包文件名（引导用户选择对应 zip） */
    zipName: string
    /** 体积提示（如「约 320MB」） */
    sizeHint: string
    /** 生效目录绝对路径（用户安装优先，其次随包资源） */
    dir: string
    /** 是否就绪（必要文件齐全） */
    ready: boolean
    /** 是否由用户安装（data/models 下） */
    userInstalled: boolean
}

/** 两个本地模型的整体状态（智能检索开关判定） */
export interface KbLocalModelsStatus {
    rewrite: KbLocalModelStatus
    rerank: KbLocalModelStatus
    /** 两者是否都就绪（都就绪才允许开启智能检索） */
    bothReady: boolean
}

/** 知识库检索增强配置（settings.json 的 kbRetrievalConfig） */
export interface KbRetrievalConfig {
    /** 查询改写触发长度阈值（归一化后查询超过该字数即触发改写，范围 5~20，默认 10） */
    rewriteTriggerLen: number
    /** 查询改写触发口语化评分阈值（范围 15~40，默认 25） */
    rewriteOralThreshold: number
    /** 改写相关性校验下限（改写查询与原查询语义相似度低于此值即弃用，范围 0.45~0.70，默认 0.55） */
    rewriteSimilarityMin: number
    /** 向量路相似度下限（低于此值直接丢弃，宁缺毋滥，范围 0.35~0.75，默认 0.5） */
    vectorSimilarityMin: number
    /** RRF 融合平滑常数 k（范围 50~80，默认 60） */
    rrfK: number
    /** RRF 融合后截取的候选数（重排只处理这 N 条，范围 30~100，默认 50） */
    rrfTopN: number
    /** 时间因子半衰期（天，范围 15~90，默认 30） */
    halfLifeDays: number
    /** 三因子权重（α 相关度 + β 时间 + γ 点击，三者之和恒为 1） */
    weights: KbRetrievalWeights
    /** 点击平滑封顶（默认 0.80，范围 0.6~0.9，防单篇文档长期垄断） */
    clickCap: number
    /** 重排候选数（默认 20，粗排截断后的精排档，范围 10~30） */
    rerankCandidates: number
    /** 重排超时（毫秒，超时降级为 RRF 分兜底，默认 3000） */
    rerankTimeoutMs: number
    /** 语义带阈值（logit 展开后相邻候选差距 ≤ 该值划入同一语义带，带内业务微调、带间锁序；范围 0~0.2，默认 0.05，0 = 纯语义序） */
    relBand: number
    /** 语义带宽上限（带内首尾跨度 ≤ 该值，阻止链式贪心把高分候选全部链进同一带；范围 0.05~0.5，默认 0.15，0 = 无上限） */
    bandCap: number
    /** 智能检索开关（true：bge-reranker 模型对候选打分作为 α 相关度，默认 true；false：跳过模型打分，α 回退 RRF 分） */
    smartRetrievalEnabled: boolean
    /** 改写超时（毫秒，含排队，超时降级为规则 / 原查询，默认 3000） */
    rewriteTimeoutMs: number
    /** 文本块目标字符长度（默认 400，对齐重排器 512 token 窗口；改动需重索引） */
    chunkSize: number
    /** 相邻文本块重叠字符数（默认 80） */
    chunkOverlap: number
    /** 父段（parent）上限字符数（默认 4000，标题级 section 聚合上限，范围 1000~8000） */
    parentMaxLen: number
    /** 关键词路质量门：进入融合的候选必须命中 term 数 ≥ 该值（范围 1~5，默认 2） */
    keywordQualityGate: number
    /** 关键词路质量门：BM25 分位门槛（命中 term 数不足时，位于结果集前该分位才放行，范围 0~0.5，默认 0.25） */
    keywordBM25Quantile: number
    /** 融合权重（W-RRF：score = Σ w_route / (k + rank)，对称化两路地位不均） */
    fuseWeights: KbFuseWeights
    /** 惰性改写阈值：q0 召回 ≥ 该值即跳过改写查询（q1..）的检索与融合（范围 0~50，默认 10，0 = 关闭惰性） */
    rewriteLazyThreshold: number
    /** 时间因子封底（旧文件保留基础竞争力，范围 0~0.5，默认 0.25；来源仍 mtime） */
    timeFloor: number
    /** 点击衰减半衰期（天，反馈计数按 0.5^(age/半衰期) 衰减，范围 30~365，默认 90） */
    clickHalfLifeDays: number
    /** 停留正反馈阈值（毫秒，打开结果停留 ≥ 该值上报 dwell 正反馈，范围 3000~60000，默认 10000） */
    dwellPositiveMs: number
    /** 语义缓存命中阈值（新查询与缓存 query 向量余弦 ≥ 该值命中近似缓存，范围 0.9~0.99，默认 0.95） */
    semanticCacheThreshold: number
    /** 语义缓存容量（独立小容量，范围 50~1000，默认 200） */
    semanticCacheMax: number
    /** 关键词查询风格：both 整句短语 + 分词补召回（默认）/ phrase 仅整句短语 / terms 仅分词 */
    kwQueryStyle: 'both' | 'phrase' | 'terms'
    /** 检索结果缓存配置 */
    cache: {
        /** 缓存 TTL（秒，默认 900 即 15 分钟） */
        ttlSeconds: number
        /** 最大缓存条目（默认 2000，超出按创建时间淘汰最旧） */
        maxEntries: number
    }
}

/** W-RRF 融合权重（两路候选数对称化 + 地位校正，默认向量 1.0 / 关键词 0.85） */
export interface KbFuseWeights {
    /** 向量路权重（范围 0.5~1.5，默认 1.0） */
    vector: number
    /** 关键词路权重（范围 0.3~1.5，默认 0.85） */
    keyword: number
}

/** 三因子权重（α 相关度 / β 时间 / γ 点击，和恒为 1；用于三因子粗排） */
export interface KbRetrievalWeights {
    /** 相关度权重 α（默认 0.70，范围 0.60~0.80；粗排相关度项取模型打分，智能检索关闭 / 缺失时回退 RRF 分归一化） */
    model: number
    /** 时间权重 β（默认 0.20，范围 0.15~0.25） */
    time: number
    /** 点击权重 γ（默认 0.10，范围 0.05~0.15，硬约束不可超 0.15） */
    click: number
}

/** 知识库桌面能力 */
export interface KbAPI {
    /** 扫描文件管理根目录下所有文本文件，附带各文件的向量化状态（全量，不分页） */
    scan: () => Promise<KbFile[]>
    /**
     * 知识库概览：分页文件列表 + 统计概览（一次目录扫描同时产出，避免重复遍历）
     *
     * @param opts.offset 起始偏移（默认 0）
     * @param opts.limit 本页条数（默认 50，上限 500）
     * @param opts.refresh 是否强制重新扫描（跳过短时扫描缓存，刷新按钮用）
     */
    overview: (opts?: { offset?: number; limit?: number; refresh?: boolean }) => Promise<KbOverview>
    /** 为指定文件手动向量化（分块 + 本地 ONNX 嵌入），返回批量结果 */
    vectorize: (paths: string[]) => Promise<KbVectorizeResult>
    /**
     * 混合检索：门控改写 → 双路召回（向量阈值过滤）→ RRF 融合 → 三因子重排 → 返回
     * @param opts.rewrite 是否启用查询改写（缺省跟随配置；false 强制关闭）
     * @param opts.rerank 是否启用三因子重排（缺省跟随配置；false 强制关闭）
     */
    search: (
        query: string,
        top?: number,
        mode?: KbSearchMode,
        display?: KbDisplayMode,
        opts?: { rewrite?: boolean; rerank?: boolean }
    ) => Promise<KbSearchResult>
    /**
     * 文件内容匹配（类 IDE Find in Files）：直接扫描原文做关键字 / 正则匹配
     *
     * 不经过向量索引——未索引、仅元信息、已跳过的文件同样能搜到，结果带行号与行内容。
     */
    grep: (options: KbGrepOptions) => Promise<KbGrepResult>
    /** 结果卡点击埋点：点击计数 +1（fire-and-forget，兼容保留，等价 feedback(click)） */
    click: (filePath: string) => Promise<void>
    /**
     * 反馈埋点（升级版点击）：click / dwell（停留正反馈）/ skip（跳过负反馈）/ helpful / unhelpful
     * fire-and-forget，三因子重排的点击因子按 feedback 表半衰衰减计数（D15 修复）
     */
    feedback: (input: {
        file_path: string
        event_type: 'click' | 'dwell' | 'skip' | 'helpful' | 'unhelpful'
        dwell_ms?: number
    }) => Promise<void>
    /** 相似文件推荐：给定文件，找出语义最相近的其他文件 */
    similar: (path: string, top?: number) => Promise<KbSimilarResult[]>
    /** 清理原文件已不存在的索引，返回清理的文件路径数 */
    cleanOrphans: () => Promise<number>
    /** 清空向量索引（传 paths 只清指定文件，不传清全部），返回清除的文件数 */
    clear: (paths?: string[]) => Promise<number>
    /** 查询知识库统计概览 */
    stats: () => Promise<KbStats>
    /** 分页扫描可转换文档（.doc / .docx / .xls / .xlsx），附带转换状态（滚动分页） */
    convertScan: (opts?: { offset?: number; limit?: number }) => Promise<KbConvertPage>
    /** 批量转换指定文档为 Markdown（同目录同名 .md），返回批量结果 */
    convert: (paths: string[]) => Promise<KbConvertResult>
    /** 列出被标记为「跳过」的文件（无法向量化，自动维护不再处理） */
    skipped: () => Promise<KbSkippedFile[]>
    /** 取消跳过标记（传 paths 只清指定文件，不传清全部），返回清除的条数；清除后下一轮会重新尝试向量化 */
    unskip: (paths?: string[]) => Promise<number>
    /**
     * 重建索引：清空全部向量索引后按当前规则重新向量化
     * （表格数据 / 超大文件降级为「仅元信息」），用于规则升级后修复历史索引
     */
    rebuild: () => Promise<KbRebuildResult>
    /** 列出全部「原始文档 ↔ 产物 md」转换关联（文件目录过滤源文档 / 标记产物用） */
    docLinks: () => Promise<KbDocLink[]>
    /**
     * 订阅知识库自动维护进度事件（自动转换 / 向量化进行中实时推送）
     * @param listener 进度回调（事件含阶段 / 进度 / 汇总）
     * @returns 取消订阅函数
     */
    onProgress: (listener: (event: KbMaintainEvent) => void) => () => void
}

/** AI 记忆桌面能力 */
export interface MemAPI {
    /** 写入一条记忆（自动嵌入；与现有相似记忆余弦 > 阈值时合并去重） */
    add: (input: {
        content: string
        type?: MemoryType
        importance?: number
        ttlHours?: number
        source?: MemorySource
        sourceId?: string
        linkPath?: string
        projectKey?: string | null
    }) => Promise<AiMemory>
    /** 更新记忆（内容变化则重新嵌入；可升重要度 / 改类型 / 续期 / 恢复遗忘） */
    update: (
        id: number,
        patch: {
            content?: string
            type?: MemoryType
            importance?: number
            ttlHours?: number | null
            linkPath?: string | null
            status?: MemoryStatus
            projectKey?: string | null
        }
    ) => Promise<AiMemory>
    /** 核心召回：混合检索 + 记忆加权，返回 top 条（带分数分解） */
    recall: (
        context: string,
        opts?: {
            top?: number
            type?: MemoryType
            minImportance?: number
            sourceId?: string
            projectKey?: string
        }
    ) => Promise<MemoryHit[]>
    /** 定向检索（显式搜索，默认不衰减） */
    search: (
        query: string,
        opts?: { top?: number; type?: MemoryType; projectKey?: string }
    ) => Promise<MemoryHit[]>
    /** 列表（筛选 / 关键字） */
    list: (filter?: MemoryListFilter) => Promise<AiMemory[]>
    /** 详情（读取即累计访问计数、刷新访问时间） */
    get: (id: number) => Promise<AiMemory | null>
    /** 删除（软删 → status=forgotten；permanent 真删） */
    remove: (id: number, opts?: { permanent?: boolean }) => Promise<void>
    /** 关联跳转：返回记忆 link_path 对应知识库文件内容片段 */
    resolveLink: (id: number) => Promise<{ path: string; content: string } | null>
    /** 统计概览 */
    stats: () => Promise<MemoryStats>
    /** 相似合并：扫描余弦 > 阈值的记忆对自动合并 */
    merge: (threshold?: number) => Promise<{ merged: number; removed: number }>
    /** 清理：过期记忆软删 + LRU 冷落淘汰 */
    cleanup: () => Promise<{ expired: number; lru: number; kept: number }>
}

// ============================================================
// 局域网传输（手机 ↔ 电脑 互传文件 / 剪贴板 / 文字）
// ============================================================

/** 传输服务运行状态 */
export type TransferState = 'idle' | 'starting' | 'running' | 'error'

/** 传输消息类型：text 文字消息 / clipboard 剪贴板 */
export type TransferMessageKind = 'text' | 'clipboard'

/** 传输方向：pc2mobile 电脑→手机 / mobile2pc 手机→电脑 */
export type TransferDirection = 'pc2mobile' | 'mobile2pc'

/** 传输文件状态：ready 就绪 / done 已完成 / failed 文件已丢失 */
export type TransferFileStatus = 'ready' | 'done' | 'failed'

/** 局域网地址候选（多网卡时供用户选择二维码使用的地址） */
export interface TransferAddress {
    /** IPv4 地址 */
    address: string
    /** 网卡名 */
    iface: string
    /** 展示标签（地址（网卡名）） */
    label: string
}

/** 传输设备（手机浏览器，deviceId 由前端 localStorage 生成） */
export interface TransferDeviceDTO {
    id: string
    name: string
    ua: string
    lastIp: string
    blocked: boolean
    /** 当前是否有活跃连接（SSE 在线） */
    online: boolean
    firstSeen: string
    lastSeen: string
}

/** 传输消息（文字消息与剪贴板共用一条时间线） */
export interface TransferMessageDTO {
    id: number
    kind: TransferMessageKind
    direction: TransferDirection
    deviceId: string | null
    deviceName: string
    content: string
    pinned: boolean
    createdAt: string
}

/** 传输文件 */
export interface TransferFileDTO {
    id: number
    direction: TransferDirection
    deviceId: string | null
    deviceName: string
    fileName: string
    /** 磁盘绝对路径（仅桌面端展示，手机端不返回） */
    absPath: string
    size: number
    status: TransferFileStatus
    /** 电脑→手机：被下载的时间 */
    downloadedAt: string | null
    createdAt: string
    /** 磁盘上是否仍存在（读取时校验） */
    exists: boolean
}

/** 传输状态快照 */
export interface TransferStatus {
    state: TransferState
    /** 实际监听端口（未运行为 0） */
    port: number
    /** 开启失败原因 */
    error: string
    /** 本机可用局域网地址 */
    addresses: TransferAddress[]
    /** 当前选中地址（二维码 / 链接使用） */
    activeAddress: string
    /** 手机访问链接（含令牌，未运行时为空串） */
    url: string
    /** 在线设备数 */
    onlineDevices: number
    /** 收发统计 */
    stats: {
        /** 手机 → 电脑 收到的文件数 */
        received: number
        /** 电脑 → 手机 待发 / 已发文件数 */
        sent: number
        /** 消息总数（文字 + 剪贴板） */
        messages: number
    }
}

/** 传输设置（并入 AppSettings.transfer） */
export interface TransferSettings {
    /** 监听端口（默认 43112，开发环境为 43212；被占用时自动向后尝试） */
    port: number
    /** 是否要求 PIN 二次校验（默认关闭） */
    requirePin: boolean
    /** 6 位数字 PIN */
    pin: string
    /** 手机是否可浏览 / 下载「文件管理根目录」（关闭则仅限传输目录） */
    allowBrowseFileRoot: boolean
    /** 单文件上传大小上限（MB） */
    maxUploadMb: number
    /** 是否随应用启动自动开启（默认关闭） */
    autoStart: boolean
    /** 是否监听电脑剪贴板变化并同步给手机（默认开启） */
    clipboardWatch: boolean
    /** 传输目录文件保留天数（0 = 不自动清理） */
    autoCleanDays: number
}

/** 手机端目录浏览条目 */
export interface TransferBrowseEntry {
    name: string
    isDir: boolean
    size: number
    /** 修改时间（毫秒时间戳） */
    mtime: number
}

/** 手机端目录浏览结果 */
export interface TransferBrowseResult {
    /** 根标识：transfer 传输目录 / files 文件管理根目录 */
    root: 'transfer' | 'files'
    /** 当前相对路径（空串表示根目录） */
    path: string
    /** 上级相对路径（已在根目录时为 null） */
    parent: string | null
    entries: TransferBrowseEntry[]
}

/** 传输事件（主进程 → 桌面渲染层 / 手机端） */
/**
 * 进行中的文件传输（大文件传输期间两端都能看到进度）
 *
 * 手机上传时由服务端边写盘边上报；手机下载时由服务端边读盘边上报。
 * `done` 为真的那一条是结束通知，前端据此把该行从进度列表移除。
 */
export interface TransferProgressDTO {
    /** 传输会话 id（同一次传输的多条进度事件共用） */
    id: string
    /** 方向：mobile2pc 手机上传 / pc2mobile 手机下载 */
    direction: TransferDirection
    /** 文件名 */
    fileName: string
    /** 已传输字节 */
    received: number
    /** 总字节（客户端未给 Content-Length 时为 0，表示未知） */
    total: number
    /** 来源 / 目标设备名 */
    deviceName: string
    /** 是否已结束 */
    done: boolean
}

export type TransferEvent =
    | { type: 'state'; state: TransferState; port: number; error: string }
    | { type: 'device'; action: 'online' | 'offline' | 'update'; device: TransferDeviceDTO }
    | { type: 'message'; message: TransferMessageDTO }
    | { type: 'file'; action: 'added' | 'downloaded' | 'removed'; file: TransferFileDTO }
    /** 文件传输进度（大文件传输过程中持续推送） */
    | { type: 'progress'; progress: TransferProgressDTO }
    /** 批量变更（清空消息 / 清理记录等）后提示客户端整体重拉 */
    | { type: 'refresh' }

/** 局域网传输能力（桌面页） */
export interface TransferAPI {
    /** 获取运行状态与统计 */
    status: () => Promise<TransferStatus>
    /** 开启局域网传输（可选指定端口） */
    start: (port?: number) => Promise<TransferStatus>
    /** 关闭局域网传输（断开全部连接，令牌作废） */
    stop: () => Promise<TransferStatus>
    /** 切换二维码使用的局域网地址 */
    setAddress: (address: string) => Promise<TransferStatus>
    /** 重新生成访问令牌（旧二维码立即失效） */
    rotateToken: () => Promise<TransferStatus>
    /** 生成二维码（SVG 字符串），缺省使用当前选中地址 */
    qrcode: (address?: string) => Promise<{ url: string; svg: string }>
    /** 设备列表 */
    deviceList: () => Promise<TransferDeviceDTO[]>
    /** 更新设备（重命名 / 拉黑） */
    deviceUpdate: (id: string, patch: { name?: string; blocked?: boolean }) => Promise<boolean>
    /** 移除设备记录 */
    deviceRemove: (id: string) => Promise<boolean>
    /** 分页列出消息（kind 过滤，before 为翻页游标） */
    messageList: (params?: {
        kind?: TransferMessageKind
        limit?: number
        before?: number
    }) => Promise<TransferMessageDTO[]>
    /** 发送文字消息给手机 */
    messageSend: (content: string) => Promise<TransferMessageDTO>
    /** 删除单条消息 */
    messageRemove: (id: number) => Promise<boolean>
    /** 清空消息（置顶保留） */
    messageClear: (kind?: TransferMessageKind) => Promise<number>
    /** 读取电脑当前剪贴板文本 */
    clipboardRead: () => Promise<string>
    /** 把文本推送到手机（缺省读当前剪贴板） */
    clipboardPush: (content?: string) => Promise<TransferMessageDTO>
    /** 把文本写入电脑剪贴板 */
    clipboardWrite: (content: string) => Promise<boolean>
    /** 文件列表（缺省返回收件箱 + 发件箱） */
    fileList: (direction?: TransferDirection) => Promise<TransferFileDTO[]>
    /** 把磁盘文件加入发件箱（电脑 → 手机） */
    fileAdd: (paths: string[]) => Promise<TransferFileDTO[]>
    /** 弹系统文件选择框并加入发件箱，取消返回空数组 */
    filePick: () => Promise<TransferFileDTO[]>
    /** 移除文件记录（可选同时删除磁盘文件） */
    fileRemove: (id: number, deleteDisk?: boolean) => Promise<boolean>
    /** 用系统应用打开 / 在文件夹中显示 */
    fileOpen: (id: number, reveal?: boolean) => Promise<boolean>
    /** 获取传输设置 */
    settings: () => Promise<TransferSettings>
    /** 更新传输设置 */
    setSettings: (patch: Partial<TransferSettings>) => Promise<TransferSettings>
    /** 打开传输目录 */
    openDir: () => Promise<boolean>
    /** 订阅传输事件（返回取消订阅函数） */
    onEvent: (listener: (event: TransferEvent) => void) => () => void
}

/**
 * AI 桌面操作活动状态
 *
 * 主进程在 computer_* 工具执行期间广播给全部窗口，渲染层据此显示全屏遮罩，
 * 提醒用户此时鼠标与键盘由 AI 接管，不要手动干预。
 */
export interface ComputerActivity {
    /** 是否正在被 AI 使用 */
    active: boolean
    /** 当前动作（截图 / 点击 / 输入…），仅在 active 时有值 */
    action?: string
    /** 本次使用开始的时间戳（毫秒） */
    since?: number
}

/**
 * 桌面操作能力（AI 使用电脑时的页面提示遮罩订阅）
 */
export interface ComputerAPI {
    /**
     * 订阅 AI 桌面操作活动状态
     *
     * @param listener 活动状态变化回调
     * @returns 取消订阅函数
     */
    onActivity: (listener: (activity: ComputerActivity) => void) => () => void
}

/**
 * 浏览器操作设置（并入 AppSettings.browser；智能体设置 → 浏览器 tab 维护）
 *
 * 浏览器工具（browser_*）经 MCP 服务提供，可用性随 MCP 服务总开关
 * （settings.mcpEnabled，在「智能体设置 → MCP 管理」切换），本组设置只描述行为参数。
 */
export interface BrowserSettings {
    /** 浏览器通道：auto = Chrome 优先 / Edge 兜底；也可强制指定 */
    channel: 'auto' | 'chrome' | 'msedge'
    /** 无头模式（默认 false：有头便于登录 / 验证码 / 观察操作） */
    headless: boolean
    /** 专用自动化配置目录（相对程序数据目录；空串 = data/browser/profile） */
    profileDir: string
    /** Laya 推理进程空闲卸载分钟数（0 = 常驻不卸载） */
    layaIdleUnloadMin: number
    /** 是否注入高危工具 browser_evaluate（默认关） */
    allowEvaluate: boolean
}

/** 浏览器决策模型（Laya）运行状态 */
export interface BrowserModelStatus {
    /** 模型文件是否就绪 */
    installed: boolean
    /** 模型安装目录 */
    dir: string
    /** 分发压缩包文件名（安装引导） */
    zipName: string
    /** 体积提示 */
    sizeHint: string
    /** 运行状态：未安装 / 已停止 / 加载中 / 就绪 / 错误 */
    state: 'uninstalled' | 'stopped' | 'loading' | 'ready' | 'error'
    /** 错误信息（state = error 时） */
    message?: string
}

/** Laya 原生问题类型（引擎支持的三种：选择 / 打分 / 判定） */
export type BrowserModelTestQuestionType = 'choice' | 'score' | 'noul'

/**
 * 原生测试问题（直接映射引擎的 QuestionDef，不经浏览器决策层封装）
 */
export interface BrowserModelTestQuestion {
    /** 问题类型：choice 选择 / score 打分 / noul 是否判定 */
    type: BrowserModelTestQuestionType
    /** 指令文本（模型要回答的指令） */
    instructions: string
    /**
     * 选项（按类型解释）：
     * - choice：每行一个选项标签（模型输出其中一个标签）
     * - score：等级描述（自 0 级起，每行一级）
     * - noul：两行（false 描述 / true 描述，可留空用引擎默认文案）
     */
    criteria: string[]
}

/** 浏览器模型测试单条结果 */
export interface BrowserModelTestCase {
    /** 用例名（问题指令原文） */
    name: string
    /** 问题类型（原样回传，UI 按类型渲染答案） */
    type: BrowserModelTestQuestionType
    /** 模型答案（choice: 选中标签；score: 期望等级；noul: true 概率） */
    answer: string
    /** 选中项标签（仅 choice；概率条高亮用） */
    picked?: string
    /** 置信度（0~1，校准口径 answer_confidence，跨类型可比） */
    confidence: number
    /** 耗时（毫秒，同一次推理共享） */
    latencyMs: number
    /** 各选项 / 等级概率（键 = 标签 / 「第 N 级」，值 0~1） */
    probabilities?: Record<string, number>
    /** 调试信息（实际入参 / 出参原始 JSON，供排查模型行为） */
    debug?: {
        /** 喂给模型的入参（state + questions） */
        input: unknown
        /** 模型返回的原始结果（SystemOneResult：answers / probabilities / usage） */
        output: unknown
    }
}

/** 浏览器模型测试结果 */
export interface BrowserModelTestResult {
    /** 是否全部通过 */
    ok: boolean
    /** 总耗时（毫秒） */
    totalMs: number
    /** 逐条结果 */
    cases: BrowserModelTestCase[]
    /** 附加说明（如未安装提示） */
    message?: string
}

/**
 * Laya 模型原生能力测试输入（「测试模型」弹窗填写）
 *
 * 直接映射引擎的 `systemOne(state, questions)`：state 原样传入（不做浏览器结构包装），
 * questions 支持引擎的全部三种问题类型（choice / score / noul），可一次问多个。
 */
export interface BrowserModelTestInput {
    /** 上下文（作为 state 原样传给模型；纯文本，缺省空） */
    context?: string
    /** 问题列表（至少一个） */
    questions: BrowserModelTestQuestion[]
}

/** Laya 模型 API 信息（本地推理服务，供外部程序调用） */
export interface LayaApiInfo {
    /** 开关是否开启（settings.json 的 layaApiEnabled） */
    enabled: boolean
    /** 服务是否正在监听（开启但启动失败时为 false） */
    running: boolean
    /** 服务地址 */
    url: string
    /** 监听端口 */
    port: number
}

/** 浏览器操作能力（设置页「浏览器」tab + 工具注入门控） */
export interface BrowserAPI {
    /** 读取浏览器设置 */
    getSettings: () => Promise<BrowserSettings>
    /** 更新浏览器设置（字段缺省保持原值） */
    updateSettings: (patch: Partial<BrowserSettings>) => Promise<BrowserSettings>
    /** Laya 决策模型状态 */
    modelStatus: () => Promise<BrowserModelStatus>
    /** 安装 Laya 模型（zip 路径缺省时主进程弹选择框；用户取消返回 null） */
    installModel: (zipPath?: string) => Promise<BrowserModelStatus | null>
    /** 卸载 Laya 模型 */
    removeModel: () => Promise<BrowserModelStatus>
    /** 测试 Laya 模型的决策能力（给定目标与候选元素跑一次决策） */
    testModel: (input?: BrowserModelTestInput) => Promise<BrowserModelTestResult>
    /** Laya 模型 API 信息（本地推理服务状态 / 地址） */
    layaApiInfo: () => Promise<LayaApiInfo>
    /** 启停 Laya 模型 API 服务（开启立即监听，关闭停止） */
    setLayaApiEnabled: (enabled: boolean) => Promise<LayaApiInfo>
}

/** 通过 contextBridge 暴露给渲染进程的桌面能力 */
export interface ElectronAPI {
    app: {
        getVersions: () => Promise<AppVersions>
        /** 上报渲染进程异常，保存到主进程日志文件 */
        reportError: (dto: ReportErrorDTO) => void
        /** 弹出系统对话框选择可执行程序（.exe），用户取消返回 null */
        chooseExecutable: () => Promise<string | null>
        /** 附件文件选择（T19：返回路径由后端读取 / 校验） */
        chooseAttachment: () => Promise<{ canceled: boolean; filePath: string | null }>
        /** 目录选择（系统对话框选目录，供会话工作目录等使用），用户取消返回 canceled */
        chooseDirectory: () => Promise<{ canceled: boolean; path: string | null }>
        /** 读取系统剪贴板文件路径列表（Ctrl+V 粘贴附件用，无文件返回空数组） */
        getClipboardFiles: () => Promise<string[]>
        /** 启动选定程序（shell 打开，路径不限文件管理根目录） */
        launchProgram: (path: string) => Promise<{ ok: boolean; error?: string }>
        /** 列出系统已安装程序（开始菜单快捷方式扫描，按名称升序） */
        listInstalledPrograms: () => Promise<Array<{ name: string; path: string }>>
        /** 列出快捷启动程序（数据库持久化，按名称升序） */
        listLaunchPrograms: () => Promise<Array<{ id: number; name: string; path: string }>>
        /** 添加快捷启动程序（路径已存在时幂等返回既有条目） */
        addLaunchProgram: (
            name: string,
            path: string
        ) => Promise<{ id: number; name: string; path: string }>
        /** 移除快捷启动程序（不存在的 id 返回 false） */
        removeLaunchProgram: (id: number) => Promise<boolean>
        /** 本地服务端口状态（首页展示：开放了哪些端口、做什么用） */
        serverStatus: () => Promise<ServicePortStatus[]>
        /** 本地模型运行状态（首页卡片：Laya / 嵌入 / 改写 / 重排 是否加载 + 实际占用内存） */
        localModelRuntime: () => Promise<LocalModelRuntimeStatus[]>
    }
    flow: FlowAPI
    task: TaskAPI
    todo: TodoAPI
    plugin: PluginAPI
    file: FileAPI
    settings: SettingsAPI
    fonts: FontsAPI
    git: GitAPI
    window: WindowAPI
    kb: KbAPI
    mem: MemAPI
    mcp: McpAPI
    transfer: TransferAPI
    browser: BrowserAPI
    computer: ComputerAPI
}
