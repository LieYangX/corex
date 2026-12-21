/**
 * 内嵌插件页面桥接能力（host bridge）
 *
 * 插件页面除了调用插件自身的 invoke 动作外，还需要宿主统一提供的通用能力
 * （业务接口 / 配置 / 私有存储 / 文件 / 系统对话框 / 剪贴板 / 系统外壳 / 后台服务 / MCP 开关）。
 * 这些能力由宿主实现一次，插件页面通过 SDK（corex-plugin://__sdk__/kit.js）调用，
 * 逐项按 manifest 声明的权限门控：未授权返回带 code 的错误，页面可直接提示用户。
 *
 * 文件能力的根目录固定为插件私有数据目录 data/plugin-data/<key>/，永不暴露任意绝对路径。
 */

import { clipboard, dialog, shell } from 'electron'
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { PluginError } from './plugin-error'
import { resolveSafePath } from './permissions'
import type { PluginBridgeResult, PluginPermission } from '@shared/types'
import type { PluginContext } from './types'

/** 页面桥接所需的上下文（由插件管理器组装） */
export interface PageBridgeInput {
    /** 插件 key */
    pluginKey: string
    /** 插件私有数据目录（绝对路径，需已存在） */
    dataDir: string
    /** 已授权权限 */
    approved: ReadonlySet<PluginPermission>
    /** 插件上下文（api / log / ui / mcp 等能力面） */
    ctx: PluginContext
    /** 后台服务控制（activate 未实现时 start/stop 为 no-op） */
    service: {
        status: () => boolean
        start: () => Promise<void>
        stop: () => Promise<void>
    }
}

/**
 * 分发页面桥接方法
 *
 * @param input 桥接上下文
 * @param method 方法名（命名空间.动作）
 * @param params 方法参数
 * @returns 桥接结果（不抛异常，错误收敛到 ok=false）
 */
export async function dispatchPageBridge(
    input: PageBridgeInput,
    method: string,
    params: Record<string, unknown>
): Promise<PluginBridgeResult> {
    try {
        const data = await runBridgeMethod(input, method, params)
        return { ok: true, data }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        input.ctx.log.warn(`页面桥接 ${method} 失败：${message}`)
        return { ok: false, error: message }
    }
}

/**
 * 执行单个桥接方法
 *
 * @param input 桥接上下文
 * @param method 方法名
 * @param params 方法参数
 * @returns 方法返回值
 */
async function runBridgeMethod(
    input: PageBridgeInput,
    method: string,
    params: Record<string, unknown>
): Promise<unknown> {
    switch (method) {
        case 'service.status':
            return { running: input.service.status() }
        case 'service.start':
            await input.service.start()
            return { running: input.service.status() }
        case 'service.stop':
            await input.service.stop()
            return { running: input.service.status() }
        case 'mcp.status':
            return { enabled: input.ctx.mcp?.isToolsEnabled() ?? false, available: !!input.ctx.mcp }
        case 'mcp.setEnabled': {
            assertAvailable(input, () => !!input.ctx.mcp, '当前插件未接入 AI 工具')
            input.ctx.mcp?.setToolsEnabled(params.enabled === true)
            return { enabled: input.ctx.mcp?.isToolsEnabled() ?? false }
        }
        case 'ui.notify':
            input.ctx.ui.notify(
                String(params.message ?? ''),
                (params.type as 'info' | 'success' | 'warn' | 'error') ?? 'info'
            )
            return true
        case 'log.write': {
            const level =
                params.level === 'error' || params.level === 'warn' ? params.level : 'info'
            input.ctx.log[level](String(params.message ?? ''))
            return true
        }
        case 'error.report': {
            const message = String(params.message ?? '未知错误')
            const stack = params.stack ? `\n${String(params.stack)}` : ''
            input.ctx.log.error(`[插件页面:${input.pluginKey}] ${message}${stack}`)
            return true
        }
        default:
            return dispatchNamespaced(input, method, params)
    }
}

/**
 * 分发带权限门控的命名空间方法
 *
 * @param input 桥接上下文
 * @param method 方法名
 * @param params 方法参数
 * @returns 方法返回值
 */
async function dispatchNamespaced(
    input: PageBridgeInput,
    method: string,
    params: Record<string, unknown>
): Promise<unknown> {
    switch (method) {
        case 'api.call': {
            const channel = String(params.channel ?? '')
            if (channel.startsWith('plugin.')) {
                throw new PluginError('页面桥接不允许调用 plugin.* 接口', 'FORBIDDEN')
            }
            return input.ctx.api.call(channel, {
                params: (params.params as Record<string, string>) ?? {},
                body: params.body
            })
        }
        case 'storage.get':
            assertPermission(input, 'storage')
            return input.ctx.storage?.get(String(params.key ?? '')) ?? null
        case 'storage.set':
            assertPermission(input, 'storage')
            input.ctx.storage?.set(String(params.key ?? ''), params.value)
            return true
        case 'storage.remove':
            assertPermission(input, 'storage')
            input.ctx.storage?.remove(String(params.key ?? ''))
            return true
        case 'storage.keys':
            assertPermission(input, 'storage')
            return input.ctx.storage?.keys() ?? []
        case 'storage.clear':
            assertPermission(input, 'storage')
            input.ctx.storage?.clear()
            return true
        case 'files.read':
            assertPermission(input, 'fs:read')
            return readFileSync(resolvePluginPath(input, params.path), 'utf-8')
        case 'files.exists':
            assertPermission(input, 'fs:read')
            return existsSync(resolvePluginPath(input, params.path))
        case 'files.list':
            assertPermission(input, 'fs:read')
            return listFiles(input, params.path)
        case 'files.write':
            assertPermission(input, 'fs:write')
            return writeFile(input, params.path, params.content)
        case 'files.mkdir':
            assertPermission(input, 'fs:write')
            mkdirSync(resolvePluginPath(input, params.path), { recursive: true })
            return true
        case 'files.remove':
            assertPermission(input, 'fs:delete')
            rmSync(resolvePluginPath(input, params.path), { recursive: true, force: true })
            return true
        case 'files.open':
            assertPermission(input, 'system')
            await shell.openPath(resolvePluginPath(input, params.path))
            return true
        case 'dialog.pickFile':
            assertPermission(input, 'dialog')
            return pickFile(params)
        case 'dialog.pickDirectory':
            assertPermission(input, 'dialog')
            return pickDirectory(params)
        case 'dialog.saveFile':
            assertPermission(input, 'dialog')
            return pickSaveFile(params)
        case 'clipboard.readText':
            assertPermission(input, 'clipboard')
            return clipboard.readText()
        case 'clipboard.writeText':
            assertPermission(input, 'clipboard')
            clipboard.writeText(String(params.text ?? ''))
            return true
        case 'shell.openPath':
            assertPermission(input, 'system')
            await shell.openPath(String(params.path ?? ''))
            return true
        case 'shell.openExternal': {
            assertPermission(input, 'system')
            const url = String(params.url ?? '')
            // 只放行 http / https，避免插件页面借系统外壳打开本地协议或可执行文件
            if (!/^https?:\/\//i.test(url)) {
                throw new PluginError('只能打开 http / https 链接', 'INVALID_URL')
            }
            await shell.openExternal(url)
            return true
        }
        case 'shell.reveal':
            assertPermission(input, 'system')
            shell.showItemInFolder(String(params.path ?? ''))
            return true
        default:
            throw new PluginError(`未知桥接方法：${method}`, 'UNKNOWN_METHOD')
    }
}

/**
 * 权限断言（无权限时抛 PluginError）
 *
 * @param input 桥接上下文
 * @param perm 所需权限
 */
function assertPermission(input: PageBridgeInput, perm: PluginPermission): void {
    if (!input.approved.has(perm)) {
        throw new PluginError(`未获得权限：${perm}`, 'PERMISSION_DENIED')
    }
}

/**
 * 条件可用性断言（能力缺失时抛 PluginError）
 *
 * @param _input 桥接上下文（保留参数，便于后续按插件细化）
 * @param check 可用性判定
 * @param message 不可用时的提示
 */
function assertAvailable(_input: PageBridgeInput, check: () => boolean, message: string): void {
    if (!check()) {
        throw new PluginError(message, 'PERMISSION_DENIED')
    }
}

/**
 * 解析插件私有目录内的相对路径
 *
 * @param input 桥接上下文
 * @param raw 相对路径
 * @returns 绝对路径
 */
function resolvePluginPath(input: PageBridgeInput, raw: unknown): string {
    const rel = typeof raw === 'string' ? raw : ''
    return resolveSafePath(input.dataDir, rel || '.')
}

/**
 * 列出插件私有目录
 *
 * @param input 桥接上下文
 * @param raw 相对路径
 * @returns 条目列表
 */
function listFiles(
    input: PageBridgeInput,
    raw: unknown
): Array<{ name: string; isDir: boolean; size: number; mtimeMs: number }> {
    const dir = resolvePluginPath(input, raw)
    return readdirSync(dir, { withFileTypes: true }).map((entry) => {
        const full = join(dir, entry.name)
        const stat = statSync(full)
        return {
            name: entry.name,
            isDir: entry.isDirectory(),
            size: stat.size,
            mtimeMs: stat.mtimeMs
        }
    })
}

/**
 * 写入插件私有文件（自动创建父目录）
 *
 * @param input 桥接上下文
 * @param raw 相对路径
 * @param content 文本内容
 * @returns 写入的绝对路径
 */
function writeFile(input: PageBridgeInput, raw: unknown, content: unknown): string {
    const target = resolvePluginPath(input, raw)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, String(content ?? ''), 'utf-8')
    return target
}

/**
 * 弹出系统文件选择框
 *
 * @param params 参数（title / filters / multiple）
 * @returns 选中的路径（多个时为数组，取消返回 null）
 */
async function pickFile(params: Record<string, unknown>): Promise<string | string[] | null> {
    const filters = Array.isArray(params.filters)
        ? (params.filters as Array<{ name: string; extensions: string[] }>)
        : undefined
    const result = await dialog.showOpenDialog({
        title: String(params.title ?? '选择文件'),
        filters,
        properties: params.multiple ? ['openFile', 'multiSelections'] : ['openFile']
    })
    if (result.canceled || result.filePaths.length === 0) {
        return null
    }
    return params.multiple ? result.filePaths : result.filePaths[0]
}

/**
 * 弹出系统目录选择框
 *
 * @param params 参数（title）
 * @returns 选中的目录（取消返回 null）
 */
async function pickDirectory(params: Record<string, unknown>): Promise<string | null> {
    const result = await dialog.showOpenDialog({
        title: String(params.title ?? '选择目录'),
        properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
        return null
    }
    return result.filePaths[0]
}

/**
 * 弹出系统保存框
 *
 * @param params 参数（title / defaultName / filters）
 * @returns 选中的路径（取消返回 null）
 */
async function pickSaveFile(params: Record<string, unknown>): Promise<string | null> {
    const filters = Array.isArray(params.filters)
        ? (params.filters as Array<{ name: string; extensions: string[] }>)
        : undefined
    const result = await dialog.showSaveDialog({
        title: String(params.title ?? '保存文件'),
        defaultPath: params.defaultName ? String(params.defaultName) : undefined,
        filters
    })
    if (result.canceled || !result.filePath) {
        return null
    }
    return result.filePath
}
