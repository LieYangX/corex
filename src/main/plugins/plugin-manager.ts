/**
 * 插件统一管理器
 *
 * 统一处理：注册发现（内置 + 外部目录）、能力/结构校验、生命周期（load/unload/启停/重载）、
 * 事件执行（超时 + 错误捕获）、与 plugins 表的状态同步。
 * 插件只能通过能力白名单裁剪出的 PluginContext 触达程序内部方法。
 */

import { eq } from 'drizzle-orm'
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import AdmZip from 'adm-zip'
import { db, getNativeDatabase } from '../database/drizzle'
import { plugins } from '../database/drizzle/schema'
import { getFileRoot as getSettingsFileRoot } from '../services/settings.service'
import { getAppDataPath } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { validatePluginParams } from '@shared/validate'
import { PLUGIN_PAGE_SCHEME } from '@shared/constants'
import type {
    OperationResult,
    PluginBridgeResult,
    PluginImportPreview,
    PluginParamDef,
    PluginPermission,
    PluginPowerResult,
    PluginSummary,
    PluginType,
    PermissionInfo
} from '@shared/types'
import { ensureBuiltinPlugins, getBundledPluginKeys } from './bundled'
import { buildContext, toProgramDeps, type CapabilityDeps } from './capabilities'
import { PLUGIN_API_VERSION } from './constants'
import { loadPluginFromDir, scanPluginDirectory } from './loader'
import { dispatchPageBridge } from './page-bridge'
import {
    attachPluginManager,
    isPluginToolsEnabled,
    refreshPluginToolDefs,
    setPluginToolsEnabled
} from '../mcp/plugin-tools'
import { mapRequiresToPermissions, PERMISSION_KEYS, permissionInfoOf } from './permissions'
import { buildProgramCtx, resolveApproved } from './program'
import { createStandaloneRunAccess } from './standalone-run'
import { pluginTypeRegistry, registerBuiltinPluginTypes } from './type-registry'
import { initPluginHosts } from './hosts'
import { CAPABILITY_KEYS } from './types'
import type {
    ExecResult,
    FlowPlugin,
    PluginContext,
    PluginEvent,
    PluginInvokePayload,
    RunAccess
} from './types'

/** 插件来源 */
export type PluginSource = 'builtin' | 'external'

/** 外部插件清单文件名 */
const MANIFEST_FILE = 'manifest.json'

/** 注册表内插件条目 */
interface PluginEntry {
    plugin: FlowPlugin
    source: PluginSource
}

/** 全局默认插件执行超时（毫秒） */
export const DEFAULT_PLUGIN_TIMEOUT = 30000

/** 运行数据袋占位（onLoad 阶段不可用） */
const stubRun: RunAccess = {
    get: () => {
        throw new Error('运行数据袋仅在事件执行时可用')
    },
    set: () => {
        throw new Error('运行数据袋仅在事件执行时可用')
    },
    remove: () => {
        throw new Error('运行数据袋仅在事件执行时可用')
    },
    input: {},
    instanceId: 0,
    aborted: false,
    log: () => undefined
}

/**
 * 插件管理器
 */
export class PluginManager {
    private readonly registry = new Map<string, PluginEntry>()
    private enabledKeys = new Set<string>()
    /** 已启动后台服务的内嵌插件（activate 幂等去重） */
    private readonly activatedKeys = new Set<string>()
    private externalDir?: string

    /** zip 导入解压出的临时目录（确认导入 / 取消时清理，避免残留在系统临时区） */
    private readonly importStaging = new Set<string>()

    /** 页面打开 / 关闭按插件 key 串行，避免异步回调相互覆盖。 */
    private readonly pageTasks = new Map<string, Promise<OperationResult>>()

    /** 当前仍持有页面的持有者（页签 / 独立窗口），最后一处释放时才触发 onPageClose。 */
    private readonly pageOwners = new Map<string, Set<string>>()

    /** 存在打开页面会话的插件（用于忽略「未打开就释放 / 重复释放」的关闭回调）。 */
    private readonly pageSessions = new Set<string>()

    /**
     * 构造插件管理器
     *
     * @param deps 运行环境依赖
     */
    constructor(private readonly deps: CapabilityDeps) {}

    /**
     * 注册一个插件（内置或外部）
     *
     * @param plugin 插件定义
     * @param source 来源
     */
    register(plugin: FlowPlugin, source: PluginSource): void {
        this.validateRegistration(plugin)
        this.registry.set(plugin.key, { plugin, source })
        plugin.onLoad?.(buildContext(plugin, stubRun, this.deps))
    }

    /**
     * 扫描并注册外部插件目录
     *
     * @param dir 插件根目录
     * @returns 加载失败明细
     */
    scanExternal(dir: string): Array<{ key: string; error: string }> {
        this.externalDir = dir
        const { plugins: loaded, errors } = scanPluginDirectory(dir)
        const conflicts: Array<{ key: string; error: string }> = [...errors]
        for (const plugin of loaded) {
            if (this.registry.has(plugin.key)) {
                conflicts.push({ key: plugin.key, error: `插件 key 已存在：${plugin.key}` })
                continue
            }
            this.registry.set(plugin.key, { plugin, source: 'external' })
            plugin.onLoad?.(buildContext(plugin, stubRun, this.deps))
        }
        return conflicts
    }

    /**
     * 校验插件注册合法性
     *
     * @param plugin 插件定义
     */
    private validateRegistration(plugin: FlowPlugin): void {
        if (!plugin.key || !/^[A-Za-z0-9_.-]+$/.test(plugin.key)) {
            throw new Error(`插件 key 非法：${plugin.key}`)
        }
        for (const capability of plugin.requires ?? []) {
            if (!CAPABILITY_KEYS.includes(capability)) {
                throw new Error(`插件 ${plugin.key} 声明了不存在的能力：${capability}`)
            }
        }
        // 声明权限必须都在权限清单内
        for (const permission of plugin.permissions ?? []) {
            if (!PERMISSION_KEYS.includes(permission)) {
                throw new Error(`插件 ${plugin.key} 声明了不存在的权限：${permission}`)
            }
        }
        // apiVersion 主版本必须与程序契约一致（缺省视为 1）
        const apiVersion = plugin.apiVersion ?? 1
        if (apiVersion !== PLUGIN_API_VERSION) {
            throw new Error(
                `插件 ${plugin.key} 的 API 版本 v${apiVersion} 与程序不兼容（当前 v${PLUGIN_API_VERSION}），请更新插件`
            )
        }
        if (this.registry.has(plugin.key)) {
            throw new Error(`插件 key 重复注册：${plugin.key}`)
        }
        // 按类型注册表校验：类型必须已注册且实现对应入口函数
        const entryError = pluginTypeRegistry.validateEntryFn(plugin)
        if (entryError) {
            throw new Error(`插件 ${plugin.key} ${entryError}`)
        }
    }

    /**
     * 同步注册表到 plugins 表并刷新启停状态
     *
     */
    syncDatabase(): void {
        // 分发包自动导入的插件标为内置来源（插件管理页「内置」徽章，区别于手动导入）
        const sync = getNativeDatabase().transaction(() => {
            for (const { plugin, source } of this.registry.values()) {
                const type = this.typeOf(plugin)
                const effectiveSource = this.effectiveSource(plugin, source)
                // 内置插件首次入库时按声明全量授权；外部插件默认不授权（导入确认时写入）
                const firstApproved =
                    effectiveSource === 'builtin'
                        ? JSON.stringify(this.declaredPermissions(plugin))
                        : undefined
                const insertApproved = firstApproved !== undefined ? firstApproved : undefined
                db.insert(plugins)
                    .values({
                        plugin_key: plugin.key,
                        name: plugin.name,
                        version: plugin.version,
                        description: plugin.description,
                        source: effectiveSource,
                        type,
                        ...(insertApproved !== undefined
                            ? { approved_permissions: insertApproved }
                            : {})
                    })
                    .onConflictDoUpdate({
                        target: plugins.plugin_key,
                        set: {
                            name: plugin.name,
                            version: plugin.version,
                            description: plugin.description,
                            source: effectiveSource,
                            type
                        }
                    })
                    .run()
            }
        })
        sync()
        this.refreshEnabled()
    }

    /**
     * 从 plugins 表刷新启停状态集合
     *
     */
    private refreshEnabled(): void {
        const rows = db
            .select({ plugin_key: plugins.plugin_key, enabled: plugins.enabled })
            .from(plugins)
            .all()
        this.enabledKeys = new Set(rows.filter((row) => row.enabled).map((row) => row.plugin_key))
    }

    /**
     * 查询插件是否已注册
     *
     * @param key 插件 key
     * @returns 是否注册
     */
    isRegistered(key: string): boolean {
        return this.registry.has(key)
    }

    /**
     * 查询插件是否启用
     *
     * @param key 插件 key
     * @returns 是否启用
     */
    isEnabled(key: string): boolean {
        return this.enabledKeys.has(key)
    }

    /**
     * 查询插件的参数定义（供绑定 / 更新绑定时校验入参）
     *
     * @param key 插件 key
     * @returns 参数定义列表（插件不存在或未声明时为空数组）
     */
    getParamsSchema(key: string): PluginParamDef[] {
        return this.registry.get(key)?.plugin.paramsSchema ?? []
    }

    /**
     * 列出全部已注册插件
     *
     * @returns 插件概要列表
     */
    list(): PluginSummary[] {
        return [...this.registry.values()].map((entry) => this.toSummary(entry.plugin))
    }

    /**
     * 启用插件
     *
     * @param key 插件 key
     * @returns 插件概要
     */
    enable(key: string): PluginSummary {
        return this.setEnabled(key, true)
    }

    /**
     * 禁用插件
     *
     * @param key 插件 key
     * @returns 插件概要
     */
    disable(key: string): PluginSummary {
        return this.setEnabled(key, false)
    }

    /**
     * 写入插件启停状态（仅落库与内存标记，不触发任何副作用）
     *
     * @param key 插件 key
     * @param enabled 是否启用
     * @returns 插件概要
     */
    private applyEnabled(key: string, enabled: boolean): PluginSummary {
        const entry = this.requireEntry(key)
        db.update(plugins)
            .set({ enabled: enabled ? 1 : 0 })
            .where(eq(plugins.plugin_key, key))
            .run()
        if (enabled) {
            this.enabledKeys.add(key)
        } else {
            this.enabledKeys.delete(key)
        }
        return this.toSummary(entry.plugin)
    }

    /**
     * 设置插件启停状态（内嵌插件附带后台服务启停）
     *
     * @param key 插件 key
     * @param enabled 是否启用
     * @returns 插件概要
     */
    private setEnabled(key: string, enabled: boolean): PluginSummary {
        const entry = this.requireEntry(key)
        const summary = this.applyEnabled(key, enabled)
        // 内嵌插件随启停联动后台服务；页面上的「开启 / 关闭」走 setPower 并拿到执行结果
        if (this.typeOf(entry.plugin) === 'embed') {
            void (enabled ? this.activatePlugin(key) : this.deactivatePlugin(key)).catch(
                () => undefined
            )
        }
        return summary
    }

    /**
     * 内嵌插件启停（开启检查依赖并拉起服务，关闭停止服务与隧道）
     *
     * @param key 插件 key
     * @param on 是否开启
     * @returns 启停结果（含插件自述的依赖报告）
     */
    async setPower(key: string, on: boolean): Promise<PluginPowerResult> {
        const entry = this.requireEntry(key)
        if (this.typeOf(entry.plugin) !== 'embed') {
            throw new Error(`插件「${key}」不是内嵌插件，不支持启停`)
        }
        // 先落库，再执行依赖检查 / 服务启停：失败时状态也保持用户选择，避免下次启动又自动拉起
        const summary = this.applyEnabled(key, on)
        const result = on ? await this.activatePlugin(key) : await this.deactivatePlugin(key)
        // 启停会影响注入 MCP 的工具（禁用插件不再提供工具）
        void refreshPluginToolDefs()
        return { summary, result }
    }

    /**
     * 重载插件（按插件目录重新加载，清除模块缓存；内置与外部插件都支持）
     *
     * @param key 插件 key
     * @returns 重载后的插件概要
     */
    reload(key: string): PluginSummary {
        const entry = this.requireEntry(key)
        const pluginDir = entry.plugin.dir
        if (!pluginDir) {
            throw new Error(`插件「${key}」没有可重载的目录`)
        }
        // 直接从插件目录重新加载（内置 / 外部统一走这条路，重载判据是目录而不是来源）
        const loaded = loadPluginFromDir(pluginDir)
        if (!loaded.ok) {
            throw new Error(`插件重载失败：${loaded.error}`)
        }
        this.registry.set(key, { plugin: loaded.plugin, source: entry.source })
        loaded.plugin.onLoad?.(buildContext(loaded.plugin, stubRun, this.deps))
        this.syncDatabase()
        // 内嵌插件重载后重新拉起后台服务（与启动时宿主行为一致）
        if (this.typeOf(loaded.plugin) === 'embed' && this.enabledKeys.has(key)) {
            void this.activatePlugin(key).catch(() => undefined)
        }
        // 插件代码已更新，重新拉取它注入 MCP 的工具目录
        void refreshPluginToolDefs()
        return this.toSummary(loaded.plugin)
    }

    /**
     * 导入预览：解析插件包 manifest，返回权限清单供用户确认
     *
     * 只读解析，不复制不落库。校验目录含 manifest.json（缺 key 拒绝）。
     *
     * @param sourceDir 插件包源目录（含 manifest.json + 入口文件）
     * @returns 导入预览（含请求的权限清单）
     * @throws 目录非法时抛出异常
     */
    previewImport(sourceDir: string): PluginImportPreview {
        const manifest = this.readManifest(sourceDir)
        if (!this.externalDir) {
            throw new Error('外部插件目录未初始化')
        }
        // manifest 的 permissions 可能是任意 JSON 值，仅接受字符串数组
        const rawPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
        const permissions = rawPermissions
            .map((id) => permissionInfoOf(id as PluginPermission))
            .filter((info): info is PermissionInfo => info !== undefined)
        return {
            sourceDir,
            key: manifest.key,
            name: manifest.name,
            version: manifest.version,
            description: manifest.description ?? '',
            type: manifest.type ?? 'flow',
            apiVersion: manifest.apiVersion ?? 1,
            permissions,
            requiresConfirm: permissions.length > 0
        }
    }

    /**
     * 从 zip 预检导入：解压到临时目录 → 定位插件包目录 → 按目录预检
     *
     * 支持两种压缩形态：zip 顶层直接是插件文件（manifest.json 在根），
     * 或含单层插件目录（<插件名>/manifest.json）。
     * 解压目录登记在 importStaging，确认导入 / 取消后由 cleanupImport 清理。
     *
     * @param zipPath zip 绝对路径
     * @returns 导入预览（sourceDir 指向解压出的临时目录）
     * @throws zip 非法 / 缺少 manifest.json 时抛出异常
     */
    previewImportZip(zipPath: string): PluginImportPreview {
        if (!existsSync(zipPath)) {
            throw new Error(`插件压缩包不存在：${zipPath}`)
        }
        // 惰性清理：上次预览后未确认（用户取消）残留的解压目录
        for (const dir of this.importStaging) {
            rmSync(dir, { recursive: true, force: true })
        }
        this.importStaging.clear()
        const staging = mkdtempSync(join(tmpdir(), 'corex-plugin-import-'))
        try {
            new AdmZip(zipPath).extractAllTo(staging, true)
        } catch (error) {
            rmSync(staging, { recursive: true, force: true })
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(`插件压缩包解压失败：${message}`)
        }
        const sourceDir = locatePluginDir(staging)
        if (!sourceDir) {
            rmSync(staging, { recursive: true, force: true })
            throw new Error('压缩包中未找到 manifest.json（不是有效的插件包）')
        }
        this.importStaging.add(staging)
        const preview = this.previewImport(sourceDir)
        // 返回顶层 staging 作为清理锚点（confirm/cancel 时整体删除）
        return { ...preview, stagingDir: staging, sourceDir }
    }

    /**
     * 移除外部插件目录下同一 key 的其它目录（历史按目录名落位的旧包）
     *
     * 导入目标目录固定为 manifest.key；若旧版本按源目录名落位（如 form-config），
     * 会在扫描时与新版形成重复 key，这里一并对齐清理。
     *
     * @param key 插件 key
     * @param keepDir 本次落位目录（跳过）
     */
    private removeSameKeyDirs(key: string, keepDir: string): void {
        if (!this.externalDir || !existsSync(this.externalDir)) {
            return
        }
        for (const entry of readdirSync(this.externalDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) {
                continue
            }
            const dir = join(this.externalDir, entry.name)
            if (dir === keepDir || !existsSync(join(dir, MANIFEST_FILE))) {
                continue
            }
            try {
                const manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf-8')) as {
                    key?: string
                }
                if (manifest.key === key) {
                    rmSync(dir, { recursive: true, force: true })
                }
            } catch {
                // 单个目录 manifest 损坏：跳过，不影响本次导入
            }
        }
    }

    /**
     * 清理 zip 导入的临时目录（取消导入 / 导入完成后调用）
     *
     * @param stagingDir 临时目录（目录导入时为 undefined，忽略）
     */
    cleanupImport(stagingDir?: string): void {
        if (!stagingDir || !this.importStaging.has(stagingDir)) {
            return
        }
        this.importStaging.delete(stagingDir)
        rmSync(stagingDir, { recursive: true, force: true })
    }

    /**
     * 确认导入：把插件包目录复制到外部插件目录并加载
     *
     * 校验 approved 均为合法权限且 ⊆ manifest 声明；目标目录已存在同名插件时先移除
     * 再复制（视为更新导入）；导入后按用户授权写入 approved_permissions 并同步数据库。
     *
     * @param sourceDir 插件包源目录
     * @param approved 用户确认授权的权限子集
     * @returns 导入并加载成功的插件概要
     * @throws 目录非法 / 授权越界 / 外部插件目录未初始化 / 导入后未加载成功时抛出异常
     */
    confirmImport(sourceDir: string, approved: PluginPermission[]): PluginSummary {
        const manifest = this.readManifest(sourceDir)
        if (!this.externalDir) {
            throw new Error('外部插件目录未初始化')
        }
        // 授权校验：必须是合法权限且属于 manifest 声明（不允许越权授权）
        const declared = (
            Array.isArray(manifest.permissions) ? manifest.permissions : []
        ) as PluginPermission[]
        for (const permission of approved) {
            if (!PERMISSION_KEYS.includes(permission)) {
                throw new Error(`不存在的权限：${permission}`)
            }
            if (!declared.includes(permission)) {
                throw new Error(`权限「${permission}」不在插件声明范围内`)
            }
        }

        // 复制插件包到外部插件目录（按插件 key 命名，实现覆盖更新）
        const targetDir = join(this.externalDir, manifest.key)
        if (existsSync(targetDir)) {
            rmSync(targetDir, { recursive: true, force: true })
        }
        // 同一 key 的旧目录（历史按目录名落位的包）一并移除，避免重复加载
        this.removeSameKeyDirs(manifest.key, targetDir)
        mkdirSync(this.externalDir, { recursive: true })
        cpSync(sourceDir, targetDir, { recursive: true })

        // 重新扫描外部目录并同步数据库
        this.scanExternal(this.externalDir)
        this.syncDatabase()

        // 写入用户确认的授权（覆盖默认空授权）
        db.update(plugins)
            .set({ approved_permissions: JSON.stringify(approved) })
            .where(eq(plugins.plugin_key, manifest.key))
            .run()

        const entry = this.registry.get(manifest.key)
        if (!entry) {
            throw new Error(`插件导入后未成功加载：${manifest.key}`)
        }
        // 内嵌插件导入后立即拉起后台服务（与启动时宿主行为一致，做到导入即可用）
        if (this.typeOf(entry.plugin) === 'embed' && this.enabledKeys.has(manifest.key)) {
            void this.activatePlugin(manifest.key).catch(() => undefined)
        }
        // zip 导入：落位完成后清理解压临时目录（目录导入无 staging，自动忽略）
        for (const staging of this.importStaging) {
            if (sourceDir === staging || sourceDir.startsWith(staging + sep)) {
                this.cleanupImport(staging)
                break
            }
        }
        // 新导入的插件可能带工具目录：刷新 MCP 缓存
        void refreshPluginToolDefs()
        return this.toSummary(entry.plugin)
    }

    /**
     * 读取并解析插件包 manifest（缺 key 拒绝）
     *
     * @param sourceDir 插件包源目录
     * @returns manifest 对象
     * @throws 目录非法 / 清单解析失败时抛出异常
     */
    private readManifest(sourceDir: string): {
        key: string
        name: string
        version: string
        description?: string
        type?: PluginType
        apiVersion?: number
        permissions?: unknown
    } {
        const manifestPath = join(sourceDir, MANIFEST_FILE)
        if (!existsSync(manifestPath)) {
            throw new Error('所选目录不是有效的插件包：缺少 manifest.json')
        }
        let manifest: { key?: string; name?: string; version?: string }
        try {
            manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as {
                key?: string
                name?: string
                version?: string
            }
        } catch (error) {
            throw new Error(`插件清单解析失败：${messageOf(error)}`)
        }
        if (!manifest.key) {
            throw new Error('插件清单缺少 key 字段')
        }
        if (!manifest.name || !manifest.version) {
            throw new Error('插件清单缺少 name / version 字段')
        }
        return manifest as {
            key: string
            name: string
            version: string
            description?: string
            type?: PluginType
            apiVersion?: number
            permissions?: unknown
        }
    }

    /**
     * 统一执行入口：按类型注册表取入口函数执行（flow / embed 共用）
     *
     * 统一超时与错误捕获；插件返回业务失败或抛出异常时记录主进程日志。
     *
     * @param key 插件 key
     * @param payload 事件载荷 / 页面动作（按类型契约）
     * @param ctx 插件上下文（调用方按授权组装）
     * @returns 执行结果
     */
    async executeTyped(
        key: string,
        payload: unknown,
        ctx: PluginContext
    ): Promise<OperationResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { ok: false, error: `插件不存在：${key}` }
        }
        if (!this.enabledKeys.has(key)) {
            return { ok: false, error: '插件已禁用' }
        }
        const plugin = entry.plugin
        const typeDef = pluginTypeRegistry.require(this.typeOf(plugin))
        const fn = (plugin as unknown as Record<string, unknown>)[typeDef.entryFn]
        if (typeof fn !== 'function') {
            return { ok: false, error: `插件「${key}」缺少 ${typeDef.entryFn} 函数` }
        }
        const timeoutMs = plugin.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT
        try {
            const result = await withTimeout<OperationResult>(
                Promise.resolve(
                    (fn as (payload: unknown, context: PluginContext) => unknown).call(
                        plugin,
                        payload,
                        ctx
                    )
                ) as Promise<OperationResult>,
                timeoutMs,
                () => ({ ok: false, error: `执行超时（${timeoutMs}ms）` }) as OperationResult
            )
            if (!result.ok) {
                // 插件返回业务失败时记录到主进程日志，便于排查
                logger.error(`[插件:${key}] 执行失败：${result.error ?? '未知错误'}`)
            }
            return result
        } catch (error) {
            // 插件抛出异常时记录完整堆栈到主进程日志，便于排查根因
            logger.error(`[插件:${key}] 执行异常：${formatError(error)}`)
            return { ok: false, error: messageOf(error) }
        }
    }

    /**
     * 归一化插件类型（未显式声明时按 flow 处理）
     *
     * @param plugin 插件定义
     * @returns 插件类型
     */
    private typeOf(plugin: FlowPlugin): PluginType {
        return plugin.type ?? 'flow'
    }

    /**
     * 按插件能力组装执行上下文（按已确认授权挂载能力面）
     *
     * @param key 插件 key
     * @param run 运行数据袋
     * @returns 能力裁剪后的上下文
     */
    buildContext(key: string, run: RunAccess): PluginContext {
        const entry = this.requireEntry(key)
        return buildProgramCtx(
            entry.plugin,
            run,
            toProgramDeps(this.deps),
            resolveApproved(entry.plugin, this.getApprovedPermissions(key))
        )
    }

    /**
     * 计算插件声明的全部权限（旧 requires 映射 + manifest permissions 并集）
     *
     * @param plugin 插件定义
     * @returns 声明权限列表（去重）
     */
    private declaredPermissions(plugin: FlowPlugin): PluginPermission[] {
        return [
            ...new Set([
                ...mapRequiresToPermissions(plugin.requires ?? []),
                ...(plugin.permissions ?? [])
            ])
        ]
    }

    /**
     * 读取插件已确认授权的权限
     *
     * 内置插件恒按声明全量授权（随程序分发可信）；外部插件从 plugins 表读取，
     * 未确认的权限不授权（对应能力不挂载）。
     *
     * @param key 插件 key
     * @returns 已授权权限列表
     */
    getApprovedPermissions(key: string): PluginPermission[] {
        const entry = this.registry.get(key)
        if (!entry) {
            return []
        }
        // 内置来源（仅流程插件可为内置）：按声明全量授权（随程序分发可信）
        if (this.effectiveSource(entry.plugin, entry.source) === 'builtin') {
            return this.declaredPermissions(entry.plugin)
        }
        const row = db
            .select({ approved: plugins.approved_permissions })
            .from(plugins)
            .where(eq(plugins.plugin_key, key))
            .get()
        if (!row?.approved) {
            return []
        }
        try {
            const parsed = JSON.parse(row.approved) as unknown
            return Array.isArray(parsed)
                ? (parsed.filter((item) =>
                      PERMISSION_KEYS.includes(item as PluginPermission)
                  ) as PluginPermission[])
                : []
        } catch {
            return []
        }
    }

    /**
     * 执行插件事件处理（流程引擎入口，委托统一执行入口）
     *
     * @param key 插件 key
     * @param event 事件载荷
     * @returns 执行结果
     */
    async execute(key: string, event: PluginEvent): Promise<ExecResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { status: 'failed', error: `插件不存在：${key}` }
        }
        if (!this.enabledKeys.has(key)) {
            return { status: 'skipped', error: '插件已禁用' }
        }
        const plugin = entry.plugin
        if (this.typeOf(plugin) !== 'flow') {
            return { status: 'failed', error: `插件「${key}」不是流程插件，无法在流程中执行` }
        }
        const context = this.buildContext(key, event.run)
        // 把插件 key 注入日志命名空间，run_logs 可留痕来源
        context.log = {
            info: (message) => event.run.log('info', message, key),
            warn: (message) => event.run.log('warn', message, key),
            error: (message) => event.run.log('error', message, key)
        }
        const result = await this.executeTyped(key, event, context)
        if (result.ok) {
            return { status: 'success', data: result.data }
        }
        return { status: 'failed', error: result.error }
    }

    /**
     * 查询已注册插件定义
     *
     * @param key 插件 key
     * @returns 插件定义（未注册返回 undefined）
     */
    getPlugin(key: string): FlowPlugin | undefined {
        return this.registry.get(key)?.plugin
    }

    /**
     * 列出全部已注册插件定义（宿主遍历用）
     *
     * @returns 插件定义列表
     */
    allPlugins(): FlowPlugin[] {
        return [...this.registry.values()].map((entry) => entry.plugin)
    }

    /**
     * 重新授权外部插件（按用户新勾选的权限子集覆盖写入）
     *
     * 只允许在已声明的权限范围内授权；内置插件按声明全量授权，不允许修改。
     *
     * @param key 插件 key
     * @param approved 用户勾选的权限
     * @returns 更新后的插件概要
     */
    grantPermissions(key: string, approved: PluginPermission[]): PluginSummary {
        const entry = this.requireEntry(key)
        if (this.effectiveSource(entry.plugin, entry.source) === 'builtin') {
            throw new Error('内置插件按声明全量授权，无需重新授权')
        }
        const declared = new Set(this.declaredPermissions(entry.plugin))
        const invalid = approved.filter((permission) => !declared.has(permission))
        if (invalid.length > 0) {
            throw new Error(`以下权限不在插件声明范围内：${invalid.join('、')}`)
        }
        db.update(plugins)
            .set({ approved_permissions: JSON.stringify(approved) })
            .where(eq(plugins.plugin_key, key))
            .run()
        void refreshPluginToolDefs()
        logger.info(`[插件:${key}] 授权已更新（${approved.length} 项）`)
        return this.toSummary(entry.plugin)
    }

    /**
     * 卸载外部插件
     *
     * 顺序：停用后台服务 → 移出注册表 / 启停集合 → 删除库记录 → 删除插件目录（仅限外部插件目录内）。
     *
     * @param key 插件 key
     */
    async uninstall(key: string): Promise<void> {
        const entry = this.requireEntry(key)
        if (this.effectiveSource(entry.plugin, entry.source) === 'builtin') {
            throw new Error('内置插件不可卸载')
        }
        await this.deactivatePlugin(key)
        this.registry.delete(key)
        this.activatedKeys.delete(key)
        this.enabledKeys.delete(key)
        db.delete(plugins).where(eq(plugins.plugin_key, key)).run()
        const dir = entry.plugin.dir
        if (dir && this.externalDir && dir.startsWith(this.externalDir) && existsSync(dir)) {
            rmSync(dir, { recursive: true, force: true })
        }
        void refreshPluginToolDefs()
        logger.info(`[插件:${key}] 已卸载`)
    }

    /**
     * 取注册条目，不存在时抛错
     *
     * @param key 插件 key
     * @returns 注册条目
     */
    private requireEntry(key: string): PluginEntry {
        const entry = this.registry.get(key)
        if (!entry) {
            throw new Error(`插件不存在：${key}`)
        }
        return entry
    }

    /**
     * 组装插件概要
     *
     * @param plugin 插件定义
     * @returns 插件概要
     */
    private toSummary(plugin: FlowPlugin): PluginSummary {
        const type = this.typeOf(plugin)
        return {
            plugin_key: plugin.key,
            name: plugin.name,
            version: plugin.version,
            description: plugin.description,
            // 来源判定：只有流程插件可以是内置插件（分发包自动导入），其余类型一律外部
            source: this.effectiveSource(
                plugin,
                this.registry.get(plugin.key)?.source ?? 'builtin'
            ),
            type,
            requires: [...(plugin.requires ?? [])],
            // 声明权限（请求授权）与已确认授权（实际生效）分开透出
            permissions: this.declaredPermissions(plugin),
            approved_permissions: this.getApprovedPermissions(plugin.key),
            api_version: plugin.apiVersion ?? 1,
            params_schema: plugin.paramsSchema ?? [],
            enabled: this.enabledKeys.has(plugin.key),
            // 内嵌插件页面地址（其余类型为 null）
            page_url: type === 'embed' ? this.pageUrlOf(plugin) : null,
            // 内嵌插件多页面与界面声明（其余类型为空）
            pages: type === 'embed' ? (plugin.pages ?? []) : [],
            ui: plugin.ui ?? {},
            auto_start: plugin.autoStart !== false
        }
    }

    /**
     * 计算插件来源（内置 / 外部）
     *
     * 规则：**只有流程（flow）插件可以是内置插件**（随分发包自动导入）；
     * embed 一律按外部插件处理，由用户导入并确认授权。
     *
     * @param plugin 插件定义
     * @param source 运行期来源（注册表记录）
     * @returns 生效来源
     */
    private effectiveSource(plugin: FlowPlugin, source: PluginSource): PluginSource {
        if (this.typeOf(plugin) !== 'flow') {
            return 'external'
        }
        return source === 'external' && getBundledPluginKeys().has(plugin.key) ? 'builtin' : source
    }

    /**
     * 生成内嵌插件页面地址
     *
     * 页面经 corex-plugin:// 协议由主进程读取插件目录内的静态文件，
     * URL 的 host 为插件目录名（协议处理器据此定位插件根目录并做越界校验）。
     *
     * @param plugin 插件定义
     * @returns 页面地址（缺少目录信息时返回 null）
     */
    private pageUrlOf(plugin: FlowPlugin): string | null {
        if (!plugin.dir) {
            return null
        }
        const entry = plugin.page ?? plugin.pages?.[0]?.entry
        if (!entry) {
            return null
        }
        return `${PLUGIN_PAGE_SCHEME}://${basename(plugin.dir)}/${entry.replace(/\\/g, '/')}`
    }

    /**
     * 调用内嵌插件页面动作（渲染层 iframe 经 IPC 转发到此）
     *
     * action = 'run' 且插件声明了 paramsSchema 时，入参在主进程统一校验
     * （页面表单与校验同源，避免插件各自实现一套）。
     *
     * @param key 插件 key
     * @param payload 页面动作（action + 参数）
     * @returns 执行结果（data 原样回传页面）
     */
    async invokePage(key: string, payload: PluginInvokePayload): Promise<OperationResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { ok: false, error: `插件不存在：${key}` }
        }
        if (!this.enabledKeys.has(key)) {
            return { ok: false, error: '插件已禁用' }
        }
        const plugin = entry.plugin
        if (this.typeOf(plugin) !== 'embed') {
            return { ok: false, error: `插件「${key}」不是内嵌插件` }
        }
        if (typeof plugin.invoke !== 'function') {
            return { ok: false, error: `插件「${key}」未实现 invoke 函数` }
        }
        // 主入口参数按 manifest.paramsSchema 统一校验（页面无需重复实现）
        if (payload.action === 'run' && (plugin.paramsSchema?.length ?? 0) > 0) {
            const paramErrors = validatePluginParams(payload.payload, plugin.paramsSchema ?? [])
            if (paramErrors.length > 0) {
                return { ok: false, error: paramErrors.map((item) => item.message).join('；') }
            }
        }
        const timeoutMs = plugin.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT
        const context = this.buildContext(key, createStandaloneRunAccess(key, {}))
        try {
            const result = await withTimeout(
                Promise.resolve(plugin.invoke(payload, context)),
                timeoutMs,
                () => ({ ok: false, error: `执行超时（${timeoutMs}ms）` }) as OperationResult
            )
            if (!result.ok) {
                logger.error(
                    `[插件:${key}] 页面动作 ${payload.action} 失败：${result.error ?? '未知错误'}`
                )
            }
            return result
        } catch (error) {
            logger.error(`[插件:${key}] 页面动作 ${payload.action} 异常：${formatError(error)}`)
            return { ok: false, error: messageOf(error) }
        }
    }

    /**
     * 页面桥接调用（宿主统一能力面，按已授权权限门控）
     *
     * @param key 插件 key
     * @param method 桥接方法（命名空间.动作）
     * @param params 方法参数
     * @returns 桥接结果
     */
    async bridgeCall(
        key: string,
        method: string,
        params: Record<string, unknown>
    ): Promise<PluginBridgeResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { ok: false, error: `插件不存在：${key}` }
        }
        const plugin = entry.plugin
        if (this.typeOf(plugin) !== 'embed') {
            return { ok: false, error: `插件「${key}」不是内嵌插件` }
        }
        if (!this.enabledKeys.has(key)) {
            return { ok: false, error: '插件已禁用' }
        }
        const dataDir = this.ensurePluginDataDir(key)
        const context = this.buildContext(key, createStandaloneRunAccess(key, {}))
        return dispatchPageBridge(
            {
                pluginKey: key,
                dataDir,
                approved: resolveApproved(plugin, this.getApprovedPermissions(key)),
                ctx: context,
                service: {
                    status: () => this.activatedKeys.has(key),
                    start: async () => {
                        await this.activatePlugin(key)
                    },
                    stop: async () => {
                        await this.deactivatePlugin(key)
                    }
                }
            },
            method,
            params
        )
    }

    /**
     * 确保插件私有数据目录存在并返回绝对路径
     *
     * 开发 / 测试环境可由依赖注入的 appDataPath 覆盖（测试里不依赖 electron app）。
     *
     * @param key 插件 key
     * @returns 目录绝对路径
     */
    ensurePluginDataDir(key: string): string {
        const safe = key.replace(/[^A-Za-z0-9._-]/g, '_')
        const base = this.deps.appDataPath
            ? join(this.deps.appDataPath, 'plugin-data')
            : getAppDataPath('plugin-data')
        const dir = join(base, safe)
        mkdirSync(dir, { recursive: true })
        return dir
    }

    /**
     * 准备插件页面（页面挂载时调用）
     *
     * autoStart === false 的插件在首次打开页面时才拉起后台服务，
     * 随后触发 onPageOpen 回调（未实现时跳过）。
     * 同一插件可能同时被页签工作区与独立窗口打开，此处按持有者计数：
     * 只有第一个持有者打开时才触发 onPageOpen。
     *
     * @param key 插件 key
     * @param owner 持有者标识（页签 / 独立窗口，缺省为单一持有者）
     * @returns 执行结果
     */
    async preparePage(key: string, owner = 'page'): Promise<OperationResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { ok: false, error: `插件不存在：${key}` }
        }
        const plugin = entry.plugin
        if (this.typeOf(plugin) !== 'embed') {
            return { ok: false, error: `插件「${key}」不是内嵌插件` }
        }
        if (!this.enabledKeys.has(key)) {
            return { ok: false, error: '插件已禁用' }
        }
        return this.runPageTask(key, async () => {
            const owners = this.pageOwners.get(key) ?? new Set<string>()
            // 同一持有者重复打开（页面重载 / 重复请求）不重复计数
            if (owners.has(owner)) {
                return { ok: true }
            }
            const first = owners.size === 0
            owners.add(owner)
            this.pageOwners.set(key, owners)
            // 标记该插件处于「有页面打开」的会话中，供释放时判定是否是重复关闭
            this.pageSessions.add(key)
            if (!first) {
                return { ok: true }
            }
            const context = this.buildContext(key, createStandaloneRunAccess(key, {}))
            try {
                if (plugin.autoStart === false) {
                    await this.activatePlugin(key)
                }
                if (typeof plugin.onPageOpen === 'function') {
                    await Promise.resolve(plugin.onPageOpen(context))
                }
                return { ok: true }
            } catch (error) {
                logger.error(`[插件:${key}] 页面打开异常：${formatError(error)}`)
                owners.delete(owner)
                if (owners.size === 0) {
                    this.pageOwners.delete(key)
                    // 打开失败视为从未有过页面会话，避免随后的关闭回调误触发 onPageClose
                    this.pageSessions.delete(key)
                }
                return { ok: false, error: messageOf(error) }
            }
        })
    }

    /**
     * 释放插件页面（页面卸载时调用，触发 onPageClose 回调）
     *
     * 同一插件被多处打开时，只有最后一个持有者释放才触发 onPageClose，
     * 避免关掉独立窗口时把仍在页签里使用的插件页面资源清掉。
     *
     * @param key 插件 key
     * @param owner 持有者标识（与 preparePage 对应，缺省为单一持有者）
     * @returns 执行结果
     */
    async releasePage(key: string, owner = 'page'): Promise<OperationResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { ok: true }
        }
        return this.runPageTask(key, async () => {
            const owners = this.pageOwners.get(key)
            if (owners) {
                // 该持有者已释放过（重复关闭 / 打开失败后的兜底释放）：不重复触发回调
                if (!owners.has(owner)) {
                    return { ok: true }
                }
                owners.delete(owner)
                if (owners.size > 0) {
                    return { ok: true }
                }
                this.pageOwners.delete(key)
            } else if (!this.pageSessions.has(key)) {
                // 从未打开过页面（或已全部释放过）：忽略关闭回调，避免重复触发 onPageClose
                return { ok: true }
            }
            this.pageSessions.delete(key)
            if (typeof entry.plugin.onPageClose !== 'function') {
                return { ok: true }
            }
            if (this.typeOf(entry.plugin) !== 'embed') {
                return { ok: true }
            }
            try {
                await Promise.resolve(
                    entry.plugin.onPageClose(
                        this.buildContext(key, createStandaloneRunAccess(key, {}))
                    )
                )
                return { ok: true }
            } catch (error) {
                logger.error(`[插件:${key}] 页面关闭异常：${formatError(error)}`)
                return { ok: false, error: messageOf(error) }
            }
        })
    }

    /**
     * 按插件 key 串行执行页面生命周期操作
     *
     * 打开 / 关闭都是异步的，页签切换与窗口关闭可能同时发生；
     * 串行化保证持有者计数与回调顺序不会相互覆盖。
     *
     * @param key 插件 key
     * @param task 待执行的操作
     * @returns 操作结果
     */
    private runPageTask(
        key: string,
        task: () => Promise<OperationResult>
    ): Promise<OperationResult> {
        const previous = this.pageTasks.get(key) ?? Promise.resolve({ ok: true })
        const next = previous.then(task, task)
        this.pageTasks.set(
            key,
            next.catch(() => ({ ok: false }) as OperationResult)
        )
        return next
    }

    /**
     * 启动内嵌插件（程序启动时由内嵌宿主调用，autoStart=false 的插件由页面首次打开时调用）
     *
     * 调用插件的 activate 拉起其后台服务；未实现 activate 视为无后台服务。
     * 失败只记录日志，不阻塞程序启动；重复调用幂等。
     *
     * @param key 插件 key
     * @returns 执行结果
     */
    async activatePlugin(key: string): Promise<OperationResult> {
        const entry = this.registry.get(key)
        if (!entry) {
            return { ok: false, error: `插件不存在：${key}` }
        }
        if (this.typeOf(entry.plugin) !== 'embed') {
            return { ok: false, error: `插件「${key}」不是内嵌插件` }
        }
        if (this.activatedKeys.has(key)) {
            return { ok: true }
        }
        const plugin = entry.plugin
        if (typeof plugin.activate !== 'function') {
            this.activatedKeys.add(key)
            return { ok: true }
        }
        const context = this.buildContext(key, createStandaloneRunAccess(key, {}))
        try {
            const result = await Promise.resolve(plugin.activate(context))
            if (!result.ok) {
                logger.error(`[插件:${key}] 启动失败：${result.error ?? '未知错误'}`)
            } else {
                this.activatedKeys.add(key)
                logger.info(`[插件:${key}] 已启动`)
            }
            return result
        } catch (error) {
            logger.error(`[插件:${key}] 启动异常：${formatError(error)}`)
            return { ok: false, error: messageOf(error) }
        }
    }

    /**
     * 停止内嵌插件（禁用插件 / 程序退出时调用）
     *
     * @param key 插件 key
     * @returns 执行结果（data 为插件自述的停止说明）
     */
    async deactivatePlugin(key: string): Promise<OperationResult> {
        const entry = this.registry.get(key)
        this.activatedKeys.delete(key)
        if (!entry || typeof entry.plugin.deactivate !== 'function') {
            return { ok: true }
        }
        try {
            await Promise.resolve(
                entry.plugin.deactivate(this.buildContext(key, createStandaloneRunAccess(key, {})))
            )
            logger.info(`[插件:${key}] 已停止`)
            return { ok: true }
        } catch (error) {
            logger.error(`[插件:${key}] 停止异常：${formatError(error)}`)
            return { ok: false, error: messageOf(error) }
        }
    }
}

/**
 * 带超时的插件执行
 *
 * @param promise 插件处理 Promise
 * @param timeoutMs 超时毫秒
 * @param timeoutResult 超时时的兜底结果
 * @returns 执行结果
 */
function withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    timeoutResult: () => T
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(timeoutResult()), timeoutMs)
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * 在解压目录中定位插件包目录（含 manifest.json 的那一层）
 *
 * 兼容两种打包形态：zip 顶层直接是插件文件，或含单层插件目录
 * （<插件目录名>/manifest.json，`Compress-Archive -Path plugins/<name>` 的产物）。
 *
 * @param staging 解压临时目录
 * @returns 插件包目录（未找到返回 null）
 */
function locatePluginDir(staging: string): string | null {
    if (existsSync(join(staging, MANIFEST_FILE))) {
        return staging
    }
    for (const entry of readdirSync(staging, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue
        }
        const nested = join(staging, entry.name)
        if (existsSync(join(nested, MANIFEST_FILE))) {
            return nested
        }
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

/**
 * 格式化异常为日志文本（含调用堆栈，便于定位根因）
 *
 * @param error 异常
 * @returns 日志文本
 */
function formatError(error: unknown): string {
    if (error instanceof Error) {
        return error.stack ? `${error.message}\n${error.stack}` : error.message
    }
    return String(error)
}

/**
 * 创建插件管理器（默认接入真实运行环境）
 *
 * @param deps 可覆盖的运行环境依赖（测试时替换）
 * @returns 插件管理器实例
 */
export function createPluginManager(deps?: Partial<CapabilityDeps>): PluginManager {
    return new PluginManager({
        // 插件文件能力锚定在「文件管理根目录」（设置页可配置，默认 data/corex），
        // 与程序数据目录分离；纯 Node 工具环境（verify 脚本等）无 electron 运行时，回退到当前目录
        getFileRoot: () => {
            try {
                return getSettingsFileRoot()
            } catch {
                return process.cwd()
            }
        },
        // 打开目录用 Electron shell（懒加载，调用时才 import，避免污染纯 Node 环境）
        shellOpenPath: async (path) => {
            const { shell } = await import('electron')
            const error = await shell.openPath(path)
            if (error) {
                throw new Error(`打开目录失败：${error}`)
            }
        },
        // 插件工具注入 MCP：开关持久化在 data/plugin-mcp-tools.json，变更后刷新工具缓存
        pluginMcp: {
            isEnabled: (pluginKey) => isPluginToolsEnabled(pluginKey),
            setEnabled: (pluginKey, enabled) => setPluginToolsEnabled(pluginKey, enabled),
            refresh: () => {
                void refreshPluginToolDefs()
            }
        },
        ...deps
    })
}

/** 全局插件管理器单例 */
export const pluginManager = createPluginManager()

// 把管理器交给 MCP 插件工具层（工具执行时经 invokePage 回到插件实例）
attachPluginManager(pluginManager)

/**
 * 清理已移除插件类型的历史记录（operation / schedule / task-hook / trigger）
 *
 * 这些类型的插件在新契约下无法加载（apiVersion 2 起只支持 flow / embed），
 * 残留在 plugins 表里只会让插件管理页出现「幽灵插件」，启动时统一删除并留日志。
 */
function purgeRemovedPluginTypes(): void {
    const supported = ['flow', 'embed']
    const rows = db
        .select({ key: plugins.plugin_key, type: plugins.type })
        .from(plugins)
        .all()
        .filter((row) => !supported.includes(row.type))
    if (rows.length === 0) {
        return
    }
    for (const row of rows) {
        db.delete(plugins).where(eq(plugins.plugin_key, row.key)).run()
    }
    logger.warn(
        `已清理 ${rows.length} 个使用已移除类型的插件记录：${rows
            .map((row) => `${row.key}(${row.type})`)
            .join('、')}`
    )
}

/**
 * 初始化插件系统：注册类型 → 自动导入分发包内置插件 + 扫描外部目录 → 同步数据库 → 启动宿主
 *
 * 内置插件已全量外部化为插件包随程序分发，首次启动经 ensureBuiltinPlugins
 * 自动复制到数据目录 plugins/（本地缺失或版本落后时覆盖更新）。
 *
 * @param externalDir 外部插件根目录
 */
export async function initPluginSystem(externalDir?: string): Promise<void> {
    // 类型注册表先行：validateRegistration 按动态类型校验入口函数
    registerBuiltinPluginTypes()
    // 清理已移除插件类型（operation / schedule / task-hook / trigger）的历史记录
    purgeRemovedPluginTypes()
    if (externalDir) {
        // 分发包内置插件自动导入（含版本升级覆盖）
        await ensureBuiltinPlugins(externalDir)
        pluginManager.scanExternal(externalDir)
    }
    pluginManager.syncDatabase()
    // 宿主启动（内含内嵌插件 activate）必须 await：程序后续初始化可能依赖插件服务
    await initPluginHosts(pluginManager)
    // 插件工具注入 MCP：刷新已开启插件的工具目录（MCP 每请求重建服务器，缓存即最新）
    attachPluginManager(pluginManager)
    const toolCount = await refreshPluginToolDefs()
    if (toolCount > 0) {
        logger.info(`插件工具注入 MCP：${toolCount} 个工具`)
    }
}
