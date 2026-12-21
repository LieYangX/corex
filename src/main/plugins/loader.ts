/**
 * 外部插件目录扫描与加载
 *
 * 目录约定：data/plugins/<key>/manifest.json + index.js（CommonJS 导出 FlowPlugin 形状）。
 * 任一步失败只影响该插件，记入 errors 后继续扫其他目录。
 */

import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import type {
    PluginPageDef,
    PluginParamDef,
    PluginPermission,
    PluginType,
    PluginUiSpec,
    PresentSpec
} from '@shared/types'
import { PLUGIN_API_VERSION } from './constants'
import { PERMISSION_KEYS } from './permissions'
import { pluginTypeRegistry } from './type-registry'
import { CAPABILITY_KEYS } from './types'
import type { FlowPlugin, PluginCapability } from './types'

/** 外部插件清单文件 */
const MANIFEST_FILE = 'manifest.json'
/** 缺省入口文件名 */
const DEFAULT_ENTRY = 'index.js'

/** 外部插件清单结构 */
interface PluginManifest {
    key: string
    name: string
    version: string
    description?: string
    requires?: string[]
    /** 插件 API 契约版本（缺省 1，主版本不匹配拒绝加载） */
    apiVersion?: number
    /** 声明的权限（请求授权，导入确认后对应能力挂载） */
    permissions?: PluginPermission[]
    entry?: string
    timeoutMs?: number
    /** 插件类型：flow 流程插件 / embed 内嵌插件（缺省 flow） */
    type?: PluginType
    /** 参数定义（流程插件绑定节点时据此渲染表单并校验；内嵌插件页面可自行读取） */
    paramsSchema?: PluginParamDef[]
    /** 结果展示声明（插件返回结构化 data 时的展示偏好） */
    present?: PresentSpec
    /** 内嵌插件页面入口（embed 类型专属，相对插件目录，如 page/index.html） */
    page?: string
    /** 内嵌插件多页面声明（embed 类型专属，声明后宿主按此渲染页签） */
    pages?: PluginPageDef[]
    /** 内嵌插件界面声明（页头外壳 / 沉浸模式） */
    ui?: PluginUiSpec
    /** 是否随程序启动自动拉起后台服务（embed 类型专属，缺省 true） */
    autoStart?: boolean
}

/** 单个插件加载错误 */
export interface LoadError {
    key: string
    error: string
}

/** 目录扫描结果 */
export interface ExternalScanResult {
    plugins: FlowPlugin[]
    errors: LoadError[]
}

/**
 * 扫描目录并加载全部外部插件
 *
 * @param dir 插件根目录
 * @returns 加载结果（成功插件 + 失败明细）
 */
export function scanPluginDirectory(dir: string): ExternalScanResult {
    const result: ExternalScanResult = { plugins: [], errors: [] }
    if (!existsSync(dir)) {
        return result
    }

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const pluginDir = join(dir, entry.name)
        const loaded = loadPluginFromDir(pluginDir)
        if (loaded.ok) {
            result.plugins.push(loaded.plugin)
        } else {
            result.errors.push({ key: entry.name, error: loaded.error })
        }
    }
    return result
}

/**
 * 加载单个插件目录（外部扫描与「重载」共用）
 *
 * @param pluginDir 插件目录
 * @returns 加载结果
 */
export function loadPluginFromDir(
    pluginDir: string
): { ok: true; plugin: FlowPlugin } | { ok: false; error: string } {
    const manifestPath = join(pluginDir, MANIFEST_FILE)
    if (!existsSync(manifestPath)) {
        return { ok: false, error: `缺少 ${MANIFEST_FILE}` }
    }
    let manifest: PluginManifest
    try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as PluginManifest
    } catch (error) {
        return { ok: false, error: `清单解析失败：${messageOf(error)}` }
    }

    const manifestError = validateManifest(manifest)
    if (manifestError) {
        return { ok: false, error: manifestError }
    }

    const entry = manifest.entry ?? DEFAULT_ENTRY
    const entryPath = join(pluginDir, entry)
    if (!existsSync(entryPath)) {
        return { ok: false, error: `入口文件缺失：${entry}` }
    }

    // 内嵌插件必须声明可加载的页面入口，否则壳内页面无从打开
    if ((manifest.type ?? 'flow') === 'embed') {
        const pageError = validatePages(pluginDir, manifest)
        if (pageError) {
            return { ok: false, error: pageError }
        }
    }

    // 重新加载时清除模块缓存，保证 reload 能拿到最新代码
    delete require.cache[entryPath]
    let exported: unknown
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require(entryPath) as { default?: unknown }
        exported = (
            mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod
        ) as unknown
    } catch (error) {
        return { ok: false, error: `模块加载失败：${messageOf(error)}` }
    }

    const plugin = exported as Partial<FlowPlugin>
    const shapeError = validateShape(manifest, plugin)
    if (shapeError) {
        return { ok: false, error: shapeError }
    }
    return {
        ok: true,
        plugin: {
            key: manifest.key,
            name: manifest.name,
            version: manifest.version,
            description: manifest.description ?? '',
            type: manifest.type ?? 'flow',
            requires: (manifest.requires ?? []) as PluginCapability[],
            permissions: (manifest.permissions ?? []) as PluginPermission[],
            apiVersion: manifest.apiVersion ?? 1,
            timeoutMs: manifest.timeoutMs,
            paramsSchema: manifest.paramsSchema,
            present: manifest.present,
            page: manifest.page,
            pages: manifest.pages,
            ui: manifest.ui,
            autoStart: manifest.autoStart,
            dir: pluginDir,
            onLoad: plugin.onLoad,
            activate: plugin.activate,
            deactivate: plugin.deactivate,
            onPageOpen: plugin.onPageOpen,
            onPageClose: plugin.onPageClose,
            invoke: plugin.invoke,
            handle: plugin.handle as FlowPlugin['handle']
        }
    }
}

/**
 * 校验内嵌插件的页面入口（单页 page + 多页 pages）
 *
 * 页面必须是插件目录内的相对路径 HTML 文件（禁止绝对路径与 .. 越界），
 * 保证 corex-plugin:// 协议只可能读到插件自身的静态资源。
 *
 * @param pluginDir 插件目录
 * @param manifest 清单
 * @returns 错误信息（校验通过返回 null）
 */
function validatePages(pluginDir: string, manifest: PluginManifest): string | null {
    const pages = manifest.pages ?? []
    if (pages.length > 0) {
        const seen = new Set<string>()
        for (const def of pages) {
            if (!def.id || !/^[A-Za-z0-9_-]+$/.test(def.id)) {
                return `pages 中的 id 非法（仅允许字母数字 _ -）：${def.id ?? ''}`
            }
            if (seen.has(def.id)) {
                return `pages 中的 id 重复：${def.id}`
            }
            seen.add(def.id)
            if (!def.label) {
                return `pages 中 ${def.id} 缺少 label`
            }
            const entryError = validatePageEntry(pluginDir, def.entry, `pages[${def.id}].entry`)
            if (entryError) {
                return entryError
            }
        }
        // 多页插件允许不写 page：缺省用第一个页面作为入口
        if (!manifest.page) {
            return null
        }
    }
    if (!manifest.page) {
        return pages.length > 0 ? null : '内嵌插件缺少 page 字段（页面入口，如 page/index.html）'
    }
    return validatePageEntry(pluginDir, manifest.page, 'page')
}

/**
 * 校验单个页面入口路径
 *
 * @param pluginDir 插件目录
 * @param page 相对路径
 * @param field 字段名（错误文案定位）
 * @returns 错误信息（校验通过返回 null）
 */
function validatePageEntry(pluginDir: string, page: string, field: string): string | null {
    if (!page) {
        return `${field} 不能为空`
    }
    if (page.startsWith('/') || page.includes('..') || /^[A-Za-z]:/.test(page)) {
        return `${field} 必须是插件目录内的相对路径：${page}`
    }
    if (!page.toLowerCase().endsWith('.html')) {
        return `${field} 必须指向 html 文件：${page}`
    }
    if (!existsSync(join(pluginDir, page))) {
        return `页面文件缺失：${page}`
    }
    return null
}

/**
 * 校验清单字段
 *
 * @param manifest 清单
 * @returns 错误信息（校验通过返回 null）
 */
function validateManifest(manifest: PluginManifest): string | null {
    if (!manifest.key || !/^[A-Za-z0-9_.-]+$/.test(manifest.key)) {
        return `key 非法（仅允许字母数字 . _ -）：${manifest.key ?? ''}`
    }
    if (!manifest.name) {
        return '缺少 name 字段'
    }
    if (!manifest.version) {
        return '缺少 version 字段'
    }
    // 类型收敛：只支持 flow / embed（operation / schedule / task-hook / trigger 已移除）
    const manifestType = manifest.type ?? 'flow'
    if (manifestType !== 'flow' && manifestType !== 'embed') {
        return `插件类型「${manifestType}」已被移除（当前仅支持 flow / embed），请升级为内嵌插件版本`
    }
    const requires = manifest.requires ?? []
    for (const cap of requires) {
        if (!CAPABILITY_KEYS.includes(cap as PluginCapability)) {
            return `声明了不存在的能力：${cap}`
        }
    }
    // 声明权限必须都在权限清单内
    const permissions = manifest.permissions ?? []
    for (const permission of permissions) {
        if (!PERMISSION_KEYS.includes(permission)) {
            return `声明了不存在的权限：${permission}`
        }
    }
    // apiVersion 主版本必须与程序契约一致（缺省视为 1）
    const apiVersion = manifest.apiVersion ?? 1
    if (apiVersion !== PLUGIN_API_VERSION) {
        return `插件 API 版本 v${apiVersion} 与程序不兼容（当前 v${PLUGIN_API_VERSION}），请更新插件`
    }
    return null
}

/**
 * 校验导出对象是否符合插件形状
 *
 * @param manifest 清单
 * @param plugin 导出对象
 * @returns 错误信息（校验通过返回 null）
 */
function validateShape(manifest: PluginManifest, plugin: Partial<FlowPlugin>): string | null {
    // 按类型注册表校验入口函数（flow 要求 handle，embed 要求 invoke）
    const entryError = pluginTypeRegistry.validateEntryFn({
        ...plugin,
        type: manifest.type ?? 'flow'
    } as FlowPlugin)
    if (entryError) {
        return `导出对象${entryError}`
    }
    if (manifest.key !== plugin.key) {
        return `清单 key 与导出 key 不一致：${manifest.key} ≠ ${plugin.key ?? ''}`
    }
    return null
}

/**
 * 提取异常信息
 *
 * @param error 异常
 * @returns 异常信息字符串
 */
function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
