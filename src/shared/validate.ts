/**
 * 轻量运行时输入校验
 *
 * IPC 与 HTTP 双传输共用，后端接口入参统一在此校验，
 * 防止脏数据进入业务层。
 */

import type { KbRetrievalConfig, PluginParamDef, PluginParamError } from './types'

/** 字段校验规则 */
export interface FieldRule {
    /** 字段类型 */
    type: 'string' | 'number' | 'boolean' | 'object'
    /** 对象字段的子字段规则（对象必须为非空值且非数组） */
    properties?: Schema
    /** 是否必填（缺省 / 标量 null 视为缺失） */
    required?: boolean
    /** 字符串最大长度 */
    maxLength?: number
    /** 数字最小值 */
    min?: number
    /** 数字最大值 */
    max?: number
}

/** 对象校验 schema：字段名 → 规则 */
export type Schema = Record<string, FieldRule>

/**
 * 校验对象是否符合 schema
 *
 * @param value 待校验值
 * @param schema 校验规则
 * @returns 校验通过时返回原值
 * @throws 校验失败时抛出带中文提示的异常
 */
export function validate<T>(value: unknown, schema: Schema): T {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('参数必须是对象')
    }
    const record = value as Record<string, unknown>
    for (const [key, rule] of Object.entries(schema)) {
        const field = record[key]
        if (field === undefined || (field === null && rule.type !== 'object')) {
            if (rule.required) throw new Error(`缺少必填参数：${key}`)
            continue
        }
        switch (rule.type) {
            case 'string': {
                if (typeof field !== 'string') throw new Error(`${key} 必须是字符串`)
                if (rule.maxLength !== undefined && field.length > rule.maxLength) {
                    throw new Error(`${key} 长度不能超过 ${rule.maxLength}`)
                }
                break
            }
            case 'number': {
                if (typeof field !== 'number' || !Number.isFinite(field)) {
                    throw new Error(`${key} 必须是数字`)
                }
                if (rule.min !== undefined && field < rule.min) {
                    throw new Error(`${key} 不能小于 ${rule.min}`)
                }
                if (rule.max !== undefined && field > rule.max) {
                    throw new Error(`${key} 不能大于 ${rule.max}`)
                }
                break
            }
            case 'boolean': {
                if (typeof field !== 'boolean') throw new Error(`${key} 必须是布尔值`)
                break
            }
            case 'object': {
                if (typeof field !== 'object' || field === null || Array.isArray(field)) {
                    throw new Error(`${key} 必须是对象`)
                }
                try {
                    validate(field, rule.properties ?? {})
                } catch (error) {
                    throw new Error(
                        `${key}：${error instanceof Error ? error.message : String(error)}`
                    )
                }
                break
            }
        }
    }
    return value as T
}

/**
 * 校验正整数 ID（支持字符串数字，兼容 URL 路径参数）
 *
 * @param value ID 值
 * @returns 数字 ID
 * @throws ID 非法时抛出异常
 */
export function validateId(value: unknown): number {
    const id = typeof value === 'string' ? Number(value) : value
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
        throw new Error('ID 必须是正整数')
    }
    return id
}

/**
 * 校验插件参数（前后端共用）
 *
 * 按插件声明的参数定义逐项校验：必填、类型、长度、范围、下拉取值、
 * JSON 可解析、数组 / 映射元素类型与数量上限、分组子字段递归校验。
 * 空字符串视作未填写（必填字段不允许）。
 *
 * @param value 待校验参数对象
 * @param schema 插件参数定义列表
 * @returns 校验错误列表（无错误时为空数组）
 */
export function validatePluginParams(value: unknown, schema: PluginParamDef[]): PluginParamError[] {
    const errors: PluginParamError[] = []
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [{ key: '', message: '参数必须是对象' }]
    }
    const record = value as Record<string, unknown>
    for (const def of schema) {
        validateField(def, record, errors)
    }
    return errors
}

/**
 * 校验单个参数字段（含 group 递归）
 *
 * @param def 参数定义
 * @param record 参数对象
 * @param errors 错误收集
 */
function validateField(
    def: PluginParamDef,
    record: Record<string, unknown>,
    errors: PluginParamError[]
): void {
    const field = record[def.key]
    // 空值处理（必填校验）；group 的可见性由前端控制，后端按声明全量校验
    if (field === undefined || field === null || field === '') {
        if (def.required) {
            errors.push({ key: def.key, message: `缺少必填参数：${def.label}` })
        }
        return
    }
    switch (def.type) {
        case 'string':
        case 'textarea':
        case 'password': {
            if (typeof field !== 'string') {
                errors.push({ key: def.key, message: `${def.label} 必须是字符串` })
            } else if (def.maxLength !== undefined && field.length > def.maxLength) {
                errors.push({
                    key: def.key,
                    message: `${def.label} 长度不能超过 ${def.maxLength}`
                })
            }
            break
        }
        case 'number': {
            if (typeof field !== 'number' || !Number.isFinite(field)) {
                errors.push({ key: def.key, message: `${def.label} 必须是数字` })
            } else {
                if (def.min !== undefined && field < def.min) {
                    errors.push({ key: def.key, message: `${def.label} 不能小于 ${def.min}` })
                }
                if (def.max !== undefined && field > def.max) {
                    errors.push({ key: def.key, message: `${def.label} 不能大于 ${def.max}` })
                }
            }
            break
        }
        case 'boolean': {
            if (typeof field !== 'boolean') {
                errors.push({ key: def.key, message: `${def.label} 必须是布尔值` })
            }
            break
        }
        case 'select': {
            // optionsFrom 动态选项由主进程注入解析后校验，静态 options 直接比对
            const values = (def.options ?? []).map((option) => option.value)
            if (def.optionsFrom || def.optionsFromField) {
                // 动态选项场景值必须是字符串，具体取值由插件自身校验（避免前后端选项漂移）
                if (typeof field !== 'string') {
                    errors.push({ key: def.key, message: `${def.label} 必须是字符串` })
                }
            } else if (!values.includes(String(field))) {
                errors.push({ key: def.key, message: `${def.label} 取值不在可选范围内` })
            }
            break
        }
        case 'json': {
            if (typeof field !== 'string') {
                errors.push({ key: def.key, message: `${def.label} 必须是 JSON 字符串` })
            } else {
                try {
                    JSON.parse(field)
                } catch {
                    errors.push({ key: def.key, message: `${def.label} 不是合法的 JSON` })
                }
            }
            break
        }
        case 'array': {
            if (!Array.isArray(field)) {
                errors.push({ key: def.key, message: `${def.label} 必须是数组` })
                break
            }
            if (def.maxItems !== undefined && field.length > def.maxItems) {
                errors.push({
                    key: def.key,
                    message: `${def.label} 条目数不能超过 ${def.maxItems}`
                })
                break
            }
            if (def.itemType === 'number') {
                for (const item of field) {
                    if (typeof item !== 'number' || !Number.isFinite(item)) {
                        errors.push({ key: def.key, message: `${def.label} 的元素必须是数字` })
                        break
                    }
                }
            } else if (field.some((item) => typeof item !== 'string')) {
                errors.push({ key: def.key, message: `${def.label} 的元素必须是字符串` })
            }
            break
        }
        case 'map': {
            if (typeof field !== 'object' || field === null || Array.isArray(field)) {
                errors.push({ key: def.key, message: `${def.label} 必须是键值对象` })
                break
            }
            const entries = Object.entries(field as Record<string, unknown>)
            if (def.maxKeys !== undefined && entries.length > def.maxKeys) {
                errors.push({ key: def.key, message: `${def.label} 键数不能超过 ${def.maxKeys}` })
                break
            }
            // 值对象字段组：逐条校验子字段（必填 + 类型）
            if ((def.valueFields ?? []).length > 0) {
                for (const [rowKey, value] of entries) {
                    // 同名条目可重复（复制条目后只改选项），此时值为同构对象数组
                    const rowList = Array.isArray(value) ? value : [value]
                    for (const rawRow of rowList) {
                        if (
                            typeof rawRow !== 'object' ||
                            rawRow === null ||
                            Array.isArray(rawRow)
                        ) {
                            errors.push({
                                key: def.key,
                                message: `${def.label}.${rowKey} 必须是对象`
                            })
                            continue
                        }
                        validateMapRow(def, rowKey, rawRow as Record<string, unknown>, errors)
                    }
                }
                break
            }
            if (def.valueType === 'number') {
                for (const [key, value] of entries) {
                    if (typeof value !== 'number' || !Number.isFinite(value)) {
                        errors.push({ key: def.key, message: `${def.label}.${key} 必须是数字` })
                    }
                }
            } else {
                for (const [key, value] of entries) {
                    if (typeof value !== 'string') {
                        errors.push({ key: def.key, message: `${def.label}.${key} 必须是字符串` })
                    }
                }
            }
            break
        }
        case 'group': {
            // 分组子字段值按「组键.字段键」平铺在参数对象上
            for (const sub of def.fields ?? []) {
                const subKey = `${def.key}.${sub.key}`
                validateField({ ...sub, key: subKey }, record, errors)
            }
            break
        }
    }
}

/**
 * 校验映射表的一行值对象（键值映射的 valueFields 子字段）
 *
 * @param def 映射字段定义
 * @param rowKey 行键（用于错误定位）
 * @param row 行值对象
 * @param errors 错误收集
 */
function validateMapRow(
    def: PluginParamDef,
    rowKey: string,
    row: Record<string, unknown>,
    errors: PluginParamError[]
): void {
    for (const sub of def.valueFields ?? []) {
        const subValue = row[sub.key]
        if (sub.required && (subValue === undefined || subValue === null || subValue === '')) {
            errors.push({ key: def.key, message: `${def.label}.${rowKey}.${sub.label} 必填` })
            continue
        }
        if (subValue === undefined || subValue === null || subValue === '') {
            continue
        }
        if (sub.type === 'number') {
            if (typeof subValue !== 'number' || !Number.isFinite(subValue)) {
                errors.push({
                    key: def.key,
                    message: `${def.label}.${rowKey}.${sub.label} 必须是数字`
                })
            }
        } else if (
            (sub.type === 'string' || sub.type === 'select') &&
            typeof subValue !== 'string'
        ) {
            errors.push({
                key: def.key,
                message: `${def.label}.${rowKey}.${sub.label} 必须是字符串`
            })
        }
    }
}

/** 日志级别集合 */
export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** 渲染进程错误上报入参 schema */
/** 启动程序入参 schema（path 为添加时选择的程序绝对路径） */
export const launchProgramSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 }
}

/** 添加快捷启动程序入参 schema（name 可缺省取路径末段） */
export const addLaunchProgramSchema: Schema = {
    name: { type: 'string', maxLength: 200 },
    path: { type: 'string', required: true, maxLength: 1024 }
}

/** 移除快捷启动程序入参 schema */
export const removeLaunchProgramSchema: Schema = {
    id: { type: 'number', required: true, min: 1 }
}

export const reportErrorSchema: Schema = {
    level: { type: 'string', required: true, maxLength: 10 },
    message: { type: 'string', required: true, maxLength: 500 },
    stack: { type: 'string', maxLength: 8000 },
    source: { type: 'string', required: true, maxLength: 50 }
}

// ============================================================
// 流程引擎入参 schema
// 说明：params / input 等对象字段不在 schema 内校验，由服务层断言对象类型
// ============================================================

/** 创建流程入参 schema */
export const createFlowSchema: Schema = {
    name: { type: 'string', required: true, maxLength: 100 },
    description: { type: 'string', maxLength: 500 }
}

/** 更新流程入参 schema（字段均可选） */
export const updateFlowSchema: Schema = {
    name: { type: 'string', maxLength: 100 },
    description: { type: 'string', maxLength: 500 },
    enabled: { type: 'number', min: 0, max: 1 }
}

/** 新增中间节点入参 schema */
export const addNodeSchema: Schema = {
    flow_id: { type: 'number', required: true, min: 1 },
    name: { type: 'string', required: true, maxLength: 100 },
    position: { type: 'number', min: 1 }
}

/** 更新节点入参 schema */
export const updateNodeSchema: Schema = {
    name: { type: 'string', required: true, maxLength: 100 }
}

/** 节点排序入参 schema */
export const moveNodeSchema: Schema = {
    to_position: { type: 'number', required: true, min: 1 }
}

/** 绑定插件到事件入参 schema */
export const bindPluginSchema: Schema = {
    event_id: { type: 'number', required: true, min: 1 },
    plugin_key: { type: 'string', required: true, maxLength: 100 },
    sort_order: { type: 'number', min: 0 },
    on_error: { type: 'string', maxLength: 10 }
}

/** 更新绑定入参 schema（字段均可选） */
export const updateBindingSchema: Schema = {
    sort_order: { type: 'number', min: 0 },
    on_error: { type: 'string', maxLength: 10 },
    enabled: { type: 'number', min: 0, max: 1 }
}

/** 发布流程入参 schema */
export const publishFlowSchema: Schema = {
    note: { type: 'string', maxLength: 500 }
}

/** 回滚版本入参 schema */
export const rollbackSchema: Schema = {
    version_id: { type: 'number', required: true, min: 1 }
}

/** 启动运行入参 schema */
export const startRunSchema: Schema = {
    flow_id: { type: 'number', required: true, min: 1 },
    version_id: { type: 'number', min: 1 }
}

// ============================================================
// 任务系统入参 schema
// ============================================================

/** 创建任务入参 schema */
export const createTaskSchema: Schema = {
    title: { type: 'string', required: true, maxLength: 120 },
    description: { type: 'string', maxLength: 1000 },
    flow_id: { type: 'number', required: true, min: 1 },
    parent_task_id: { type: 'number', min: 1 },
    workdir: { type: 'string', maxLength: 200 }
}

/** 更新任务入参 schema（字段均可选） */
export const updateTaskSchema: Schema = {
    title: { type: 'string', maxLength: 120 },
    description: { type: 'string', maxLength: 1000 }
}

/** 推进 / 回退任务入参 schema */
export const moveTaskSchema: Schema = {
    action: { type: 'string', required: true, maxLength: 10 },
    remark: { type: 'string', maxLength: 1000 }
}

// ============================================================
// 待办系统入参 schema
// ============================================================

/** 创建待办入参 schema */
export const createTodoSchema: Schema = {
    title: { type: 'string', required: true, maxLength: 120 },
    description: { type: 'string', maxLength: 1000 },
    priority: { type: 'string', maxLength: 10 },
    // due_date 传 null 表示无截止日期（validate 对 null 且非必填字段直接放行）
    due_date: { type: 'string', maxLength: 10 }
}

/** 更新待办入参 schema（字段均可选） */
export const updateTodoSchema: Schema = {
    title: { type: 'string', maxLength: 120 },
    description: { type: 'string', maxLength: 1000 },
    priority: { type: 'string', maxLength: 10 },
    due_date: { type: 'string', maxLength: 10 },
    status: { type: 'string', maxLength: 10 }
}

// ============================================================
// 文件管理入参 schema
// ============================================================

/** 写入文本文件入参 schema */
export const fileWriteSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 },
    // 上限对应可编辑文件 10MB（字符数上限，ASCII 文件约 10MB，中文约 30MB）
    content: { type: 'string', required: true, maxLength: 10_000_000 },
    // 编码与 BOM（可选，缺省 UTF-8 写入；非 UTF-8 文件按读取时检测值原样写回）
    encoding: { type: 'string', maxLength: 20 },
    bom: { type: 'boolean' },
    // 传入基线时三个字段均必需；不传则保留旧插件的直接写入契约。
    expected: {
        type: 'object',
        properties: {
            text: { type: 'string', required: true, maxLength: 10_000_000 },
            encoding: { type: 'string', required: true, maxLength: 20 },
            bom: { type: 'boolean', required: true }
        }
    }
}

/** 粘贴图片入参 schema。 */
export const fileSaveImageSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 },
    mime: { type: 'string', required: true, maxLength: 32 },
    base64: { type: 'string', required: true, maxLength: 11184812 }
}

/** Markdown 分享入参 schema。 */
export const fileShareMarkdownSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 },
    content: { type: 'string', maxLength: 10_000_000 }
}

/** 系统打开文件 / 目录入参 schema */
export const fileOpenSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 },
    reveal: { type: 'boolean' }
}

/** 重命名文件 / 目录入参 schema */
export const fileRenameSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 },
    newName: { type: 'string', required: true, maxLength: 200 }
}

/** 新建文件 / 目录入参 schema */
export const fileCreateSchema: Schema = {
    dir: { type: 'string', required: false, maxLength: 1024 },
    name: { type: 'string', required: true, maxLength: 200 },
    isDir: { type: 'boolean', required: true },
    content: { type: 'string', maxLength: 10_000_000 }
}

/** 移动文件 / 目录入参 schema（paths 为数组，schema 层不支持数组类型，在 handler 内补充校验） */
export const fileMoveSchema: Schema = {
    toDir: { type: 'string', required: true, maxLength: 1024 }
}

/** 粘贴文件入参 schema（源列表经 body 显式传入，缺省读系统剪贴板） */
export const filePasteSchema: Schema = {
    dir: { type: 'string', required: false, maxLength: 1024 }
}

/** 另存为入参 schema */
export const fileSaveAsSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 },
    content: { type: 'string', required: true, maxLength: 10_000_000 },
    defaultDir: { type: 'string', required: false, maxLength: 1024 },
    suggestedName: { type: 'string', required: false, maxLength: 255 }
}

// ============================================================
// 应用设置入参 schema
// ============================================================

/** 设置文件根目录入参 schema */
export const setFileRootSchema: Schema = {
    path: { type: 'string', required: true, maxLength: 1024 }
}

/** 开关类设置入参 schema（enabled 布尔），版本控制 / 隐藏文件等开关共用 */
export const setEnabledSchema: Schema = {
    enabled: { type: 'boolean', required: true }
}

/** 编辑器字体大小设置入参 schema（size 数字，越界由服务层钳制） */
export const setEditorFontSizeSchema: Schema = {
    size: { type: 'number', required: true, min: 10, max: 22 }
}

/** 自动配对选项入参 schema。 */
export const setEditorPairsSchema: Schema = {
    brackets: { type: 'boolean', required: true },
    quotes: { type: 'boolean', required: true },
    chinese: { type: 'boolean', required: true }
}

/** 全局字体设置入参 schema（family 字符串，空字符串 = 恢复默认） */
export const setFontFamilySchema: Schema = {
    family: { type: 'string', required: true, maxLength: 100 }
}

/** 知识库本地模型空闲卸载入参 schema（minutes 0~1440，0 = 常驻） */
export const setKbIdleUnloadSchema: Schema = {
    minutes: { type: 'number', required: true, min: 0, max: 1440 }
}

/** 开启 / 关闭文件版本控制入参 schema */
export const setVersionControlSchema: Schema = setEnabledSchema

/** 提交版本入参 schema */
export const gitCommitSchema: Schema = {
    message: { type: 'string', required: true, maxLength: 200 }
}

/** 回退版本入参 schema */
export const gitRollbackSchema: Schema = {
    hash: { type: 'string', required: true, maxLength: 40 }
}

// ============================================================
// 局域网传输入参 schema
// ============================================================

/** 切换二维码地址入参 schema */
export const transferAddressSchema: Schema = {
    address: { type: 'string', required: true, maxLength: 64 }
}

/** 传输文本入参 schema（文字消息 / 写入剪贴板共用） */
export const transferContentSchema: Schema = {
    content: { type: 'string', required: true, maxLength: 20000 }
}

// ============================================================
// 插件入参 schema
// ============================================================

/** 确认导入插件入参 schema（approved 为字符串数组，schema 不支持数组，由 handler 断言） */
export const pluginImportConfirmSchema: Schema = {
    sourceDir: { type: 'string', required: true, maxLength: 4096 }
}

// ============================================================
// 知识库入参 schema
// 说明：paths 为字符串数组，schema 不支持数组字段，由 handler 断言对象类型
// ============================================================

/** 知识库向量化入参 schema（paths 为文件路径数组，由 handler 断言） */
export const kbVectorizeSchema: Schema = {}

/** 知识库清空向量入参 schema（paths 可选路径数组，由 handler 断言） */
export const kbClearSchema: Schema = {}

/** 知识库文档转换入参 schema（paths 为文件路径数组，由 handler 断言） */
export const kbConvertSchema: Schema = {}

/** 知识库取消跳过标记入参 schema（paths 可选路径数组，空 = 全部取消，由 handler 断言） */
export const kbUnskipSchema: Schema = {}

/** 知识库结果卡点击埋点入参 schema */
export const kbClickSchema: Schema = {
    file_path: { type: 'string', required: true, maxLength: 1024 }
}

/** 知识库反馈埋点入参 schema（click / dwell / skip / helpful / unhelpful） */
export const kbFeedbackSchema: Schema = {
    file_path: { type: 'string', required: true, maxLength: 1024 },
    event_type: { type: 'string', required: true, maxLength: 20 },
    dwell_ms: { type: 'number', min: 0, max: 3600000 }
}

/** 知识库文件内容匹配入参 schema（直接扫原文，不走向量索引） */
export const kbGrepSchema: Schema = {
    query: { type: 'string', required: true, maxLength: 500 },
    useRegex: { type: 'boolean' },
    caseSensitive: { type: 'boolean' },
    wholeWord: { type: 'boolean' },
    fileNameOnly: { type: 'boolean' }
}

// ============================================================
// AI 记忆入参 schema
// ============================================================

/** 记忆内容最大长度（单条原子事实） */
const MEMORY_CONTENT_MAX = 4000

/** 记忆写入入参 schema */
export const memAddSchema: Schema = {
    content: { type: 'string', required: true, maxLength: MEMORY_CONTENT_MAX },
    type: { type: 'string', maxLength: 20 },
    importance: { type: 'number', min: 1, max: 10 },
    ttlHours: { type: 'number', min: 1 },
    source: { type: 'string', maxLength: 20 },
    sourceId: { type: 'string', maxLength: 200 },
    linkPath: { type: 'string', maxLength: 1024 },
    projectKey: { type: 'string', maxLength: 200 }
}

/** 记忆更新入参 schema（字段均可选，未传保持原值） */
export const memUpdateSchema: Schema = {
    content: { type: 'string', maxLength: MEMORY_CONTENT_MAX },
    type: { type: 'string', maxLength: 20 },
    importance: { type: 'number', min: 1, max: 10 },
    ttlHours: { type: 'number', min: 1 },
    linkPath: { type: 'string', maxLength: 1024 },
    status: { type: 'string', maxLength: 10 },
    projectKey: { type: 'string', maxLength: 200 }
}

/** 记忆删除入参 schema（permanent 为 true 时物理删除，否则软删） */
export const memRemoveSchema: Schema = {
    permanent: { type: 'boolean' }
}

/** 记忆设置入参 schema（字段均可选） */
export const memSettingsSchema: Schema = {
    enabled: { type: 'boolean' },
    autoMaintain: { type: 'boolean' },
    mergeThreshold: { type: 'number', min: 0.5, max: 0.99 }
}

// ============================================================
// 浏览器操作（智能体设置 → 浏览器 tab）入参校验
// ============================================================

/** 浏览器设置更新入参 schema（字段均可选，取值合法性在服务层补强） */
export const browserUpdateSettingsSchema: Schema = {
    channel: { type: 'string', maxLength: 20 },
    headless: { type: 'boolean' },
    profileDir: { type: 'string', maxLength: 1024 },
    layaIdleUnloadMin: { type: 'number', min: 0, max: 1440 },
    allowEvaluate: { type: 'boolean' }
}

/** 浏览器模型安装入参 schema（zipPath 缺省时主进程弹文件选择框） */
export const browserModelInstallSchema: Schema = {
    zipPath: { type: 'string', maxLength: 1024 }
}

// ============================================================
// 知识库检索增强（RAG）参数校验
// ============================================================

/** 知识库检索参数数值范围（有界校验，越界整体拒绝并回滚） */
export const KB_RETRIEVAL_RANGES = {
    rewriteTriggerLen: { min: 5, max: 20 },
    rewriteOralThreshold: { min: 15, max: 40 },
    rewriteSimilarityMin: { min: 0.45, max: 0.7 },
    vectorSimilarityMin: { min: 0.35, max: 0.75 },
    rrfK: { min: 50, max: 80 },
    rrfTopN: { min: 30, max: 100 },
    halfLifeDays: { min: 15, max: 90 },
    clickCap: { min: 0.6, max: 0.9 },
    rerankCandidates: { min: 10, max: 30 },
    rerankTimeoutMs: { min: 500, max: 15000 },
    relBand: { min: 0, max: 0.2 },
    bandCap: { min: 0.05, max: 0.5 },
    rewriteTimeoutMs: { min: 500, max: 15000 },
    chunkSize: { min: 200, max: 1000 },
    chunkOverlap: { min: 0, max: 300 },
    parentMaxLen: { min: 1000, max: 8000 },
    keywordQualityGate: { min: 1, max: 5 },
    keywordBM25Quantile: { min: 0, max: 0.5 },
    fuseVector: { min: 0.5, max: 1.5 },
    fuseKeyword: { min: 0.3, max: 1.5 },
    rewriteLazyThreshold: { min: 0, max: 50 },
    timeFloor: { min: 0, max: 0.5 },
    clickHalfLifeDays: { min: 30, max: 365 },
    dwellPositiveMs: { min: 3000, max: 60000 },
    semanticCacheThreshold: { min: 0.9, max: 0.99 },
    semanticCacheMax: { min: 50, max: 1000 },
    weightModel: { min: 0.6, max: 0.8 },
    weightTime: { min: 0.15, max: 0.25 },
    weightClick: { min: 0.05, max: 0.15 }
} as const

/**
 * 校验知识库检索增强配置（设置页保存时调用）
 *
 * 硬约束：三因子权重和恒为 1、点击权重 γ 绝不超过 0.15；各数值参数有界。
 * 校验失败时抛出带中文提示的异常，调用方整体拒绝保存。
 *
 * @param config 待校验的检索参数配置
 * @throws 任一字段越界时抛出异常
 */
export function validateKbRetrievalConfig(config: KbRetrievalConfig): void {
    const ranges = KB_RETRIEVAL_RANGES
    const requireInRange = (
        value: number,
        range: { min: number; max: number },
        label: string
    ): void => {
        if (
            typeof value !== 'number' ||
            !Number.isFinite(value) ||
            value < range.min ||
            value > range.max
        ) {
            throw new Error(`${label} 必须在 ${range.min}~${range.max} 之间`)
        }
    }
    requireInRange(config.rewriteTriggerLen, ranges.rewriteTriggerLen, '改写触发长度')
    requireInRange(config.rewriteOralThreshold, ranges.rewriteOralThreshold, '口语化触发阈值')
    requireInRange(config.rewriteSimilarityMin, ranges.rewriteSimilarityMin, '改写相似度下限')
    requireInRange(config.vectorSimilarityMin, ranges.vectorSimilarityMin, '向量相似度下限')
    requireInRange(config.rrfK, ranges.rrfK, 'RRF 平滑常数')
    requireInRange(config.rrfTopN, ranges.rrfTopN, 'RRF 候选数')
    requireInRange(config.halfLifeDays, ranges.halfLifeDays, '时间半衰期')
    requireInRange(config.clickCap, ranges.clickCap, '点击封顶')
    requireInRange(config.rerankCandidates, ranges.rerankCandidates, '重排候选数')
    requireInRange(config.rerankTimeoutMs, ranges.rerankTimeoutMs, '重排超时')
    requireInRange(config.relBand, ranges.relBand, '语义带阈值')
    requireInRange(config.bandCap, ranges.bandCap, '语义带宽上限')
    requireInRange(config.rewriteTimeoutMs, ranges.rewriteTimeoutMs, '改写超时')
    if (typeof config.smartRetrievalEnabled !== 'boolean') {
        throw new Error('智能检索开关必须是布尔值')
    }
    requireInRange(config.chunkSize, ranges.chunkSize, '分块大小')
    requireInRange(config.chunkOverlap, ranges.chunkOverlap, '分块重叠')
    if (config.chunkOverlap >= config.chunkSize) {
        throw new Error('分块重叠必须小于分块大小')
    }
    requireInRange(config.parentMaxLen, ranges.parentMaxLen, '父段上限')
    requireInRange(config.keywordQualityGate, ranges.keywordQualityGate, '关键词质量门')
    requireInRange(config.keywordBM25Quantile, ranges.keywordBM25Quantile, '关键词分位门')
    const fuse = config.fuseWeights
    requireInRange(fuse.vector, ranges.fuseVector, '向量路融合权重')
    requireInRange(fuse.keyword, ranges.fuseKeyword, '关键词路融合权重')
    requireInRange(config.rewriteLazyThreshold, ranges.rewriteLazyThreshold, '惰性改写阈值')
    requireInRange(config.timeFloor, ranges.timeFloor, '时间因子封底')
    requireInRange(config.clickHalfLifeDays, ranges.clickHalfLifeDays, '点击衰减半衰期')
    requireInRange(config.dwellPositiveMs, ranges.dwellPositiveMs, '停留正反馈阈值')
    requireInRange(config.semanticCacheThreshold, ranges.semanticCacheThreshold, '语义缓存阈值')
    requireInRange(config.semanticCacheMax, ranges.semanticCacheMax, '语义缓存容量')
    const weights = config.weights
    requireInRange(weights.model, ranges.weightModel, '相关度权重 α')
    requireInRange(weights.time, ranges.weightTime, '时间权重 β')
    requireInRange(weights.click, ranges.weightClick, '点击权重 γ')
    // 权重和校验（浮点容差 1e-6）：三者之和必须为 1
    if (Math.abs(weights.model + weights.time + weights.click - 1) > 1e-6) {
        throw new Error('权重 α + β + γ 之和必须等于 1')
    }
    if (
        config.kwQueryStyle !== 'both' &&
        config.kwQueryStyle !== 'phrase' &&
        config.kwQueryStyle !== 'terms'
    ) {
        throw new Error('关键词查询风格只能是 both / phrase / terms')
    }
    if (
        typeof config.cache?.ttlSeconds !== 'number' ||
        config.cache.ttlSeconds < 30 ||
        config.cache.ttlSeconds > 86400
    ) {
        throw new Error('缓存 TTL 必须在 30~86400 秒之间')
    }
    if (
        typeof config.cache?.maxEntries !== 'number' ||
        config.cache.maxEntries < 100 ||
        config.cache.maxEntries > 100000
    ) {
        throw new Error('缓存容量必须在 100~100000 之间')
    }
}
