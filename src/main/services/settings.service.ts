/**
 * 应用设置服务
 *
 * 管理「文件管理 / 插件访问根目录」与「文件版本控制」「自动保存」等开关：
 * 文件页签与全部插件的文件操作都锚定在根目录内，与程序数据目录分离；
 * 开启版本控制后用 git 管理根目录，关闭时移除其版本库；
 * 开启自动保存后文件页签按 5 分钟间隔 / 窗口失焦自动保存变更。
 * 默认根目录为 data/corex，不存在时自动创建；设置持久化到 data/settings.json。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { app } from 'electron'
import { getAppDataDir, getAppDataPath } from '../utils/app-data-path'
import { resolveLocalPort } from '../utils/local-port'
import { ensureRepo, isGitAvailable, removeRepo } from './git.service'
import { getKbRetrievalConfig, setKbRetrievalConfig as persistRetrievalConfig } from '../rag/config'
import { DEFAULT_MEMORY_CONFIG } from '../memory/memory.types'
import type {
    AppSettings,
    BrowserSettings,
    EditorPairSettings,
    KbRetrievalConfig,
    MemorySettingsPatch,
    TransferSettings
} from '@shared/types'

/** 记忆相似合并阈值默认值（与记忆模块配置一致，越界回退用） */
const DEFAULT_MEMORY_MERGE_THRESHOLD = DEFAULT_MEMORY_CONFIG.mergeThreshold

/** 设置文件名（存放于程序数据目录） */
const SETTINGS_FILE = 'settings.json'

/** 默认文件根目录名称（位于程序数据目录下，存放用户数据） */
const DEFAULT_FILE_ROOT_NAME = 'corex'

/** 程序数据子目录名（禁止作为文件根，保证用户数据与程序数据分离） */
const RESERVED_DATA_DIRS = ['logs', 'plugins', 'plugin-data', '临时文件', '分享临时文件', '传输']

/** 局域网传输默认设置（服务默认关闭，由用户在传输页手动开启；开发环境端口后移避开打包版） */
export const DEFAULT_TRANSFER_SETTINGS: TransferSettings = {
    port: resolveLocalPort(43112),
    requirePin: false,
    pin: '',
    allowBrowseFileRoot: true,
    maxUploadMb: 2048,
    autoStart: false,
    clipboardWatch: true,
    autoCleanDays: 0
}

/** 传输端口合法范围 */
const TRANSFER_PORT_MIN = 1024
const TRANSFER_PORT_MAX = 65535

/** 单文件上传上限（MB）合法范围 */
const TRANSFER_MAX_UPLOAD_MIN = 1
const TRANSFER_MAX_UPLOAD_MAX = 10240

/** 传输目录自动清理天数上限 */
const TRANSFER_CLEAN_DAYS_MAX = 365

/** PIN 长度（6 位数字） */
const TRANSFER_PIN_LENGTH = 6

/** 编辑器字体大小默认值 / 合法范围（像素） */
const EDITOR_FONT_SIZE_DEFAULT = 13
const EDITOR_FONT_SIZE_MIN = 10
const EDITOR_FONT_SIZE_MAX = 22

/** 全局字体族名最大长度（防御异常输入） */
const FONT_FAMILY_MAX = 100

/** 知识库本地模型（嵌入 / 改写 / 重排）空闲卸载默认分钟数（0 = 常驻） */
const KB_IDLE_UNLOAD_DEFAULT = 10

/** 知识库本地模型空闲卸载分钟数上限（24 小时） */
const KB_IDLE_UNLOAD_MAX = 1440

/** 当前文件根目录缓存（设置仅在修改时变化，避免每次操作读盘） */
let cachedRoot: string | null = null

/**
 * 获取设置文件路径
 *
 * @returns 设置文件绝对路径
 */
function getSettingsFilePath(): string {
    return getAppDataPath(SETTINGS_FILE)
}

/**
 * 读取设置文件原始内容
 *
 * 文件不存在或内容损坏时按空对象处理（走默认设置）。
 *
 * @returns 设置 JSON 对象
 */
function readRaw(): Record<string, unknown> {
    try {
        const raw = readFileSync(getSettingsFilePath(), 'utf-8')
        const parsed: unknown = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null
            ? (parsed as Record<string, unknown>)
            : {}
    } catch {
        // 文件不存在或内容损坏：按默认设置处理
        return {}
    }
}

/**
 * 合并写入设置项（保留其余字段）
 *
 * @param patch 本次要写入的字段
 */
function writeRaw(patch: Record<string, unknown>): void {
    mkdirSync(dirname(getSettingsFilePath()), { recursive: true })
    const next = { ...readRaw(), ...patch }
    writeFileSync(getSettingsFilePath(), JSON.stringify(next, null, 2), 'utf-8')
}

/**
 * 获取默认文件根目录（data/corex）
 *
 * @returns 默认文件根目录绝对路径
 */
export function getDefaultFileRoot(): string {
    return getAppDataPath(DEFAULT_FILE_ROOT_NAME)
}

/**
 * 获取当前文件管理根目录
 *
 * 未配置时使用默认 data/corex；目录不存在时自动创建。
 *
 * @returns 文件管理根目录绝对路径
 */
export function getFileRoot(): string {
    if (cachedRoot) {
        return cachedRoot
    }
    const raw = readRaw()
    const configured =
        typeof raw.fileRoot === 'string' && raw.fileRoot.trim() ? raw.fileRoot.trim() : ''
    const root = resolve(configured || getDefaultFileRoot())
    // 目录不存在时自动创建（默认目录 / 用户新选的目录都可能不存在）
    mkdirSync(root, { recursive: true })
    cachedRoot = root
    return root
}

/**
 * 读取应用设置
 *
 * @returns 应用设置（当前根目录 / 程序数据目录 / 默认根目录 / 版本控制开关）
 * @author xiangwei
 */
export function getSettings(): AppSettings {
    const openAtLoginSupported = isOpenAtLoginSupported()
    // Electron 39 的查询会解析命令行，路径需加引号以保留空格。
    const loginItem = openAtLoginSupported
        ? app.getLoginItemSettings(
              process.platform === 'win32' ? { path: `"${process.execPath}"`, args: [] } : {}
          )
        : null
    return {
        openAtLoginSupported,
        openAtLogin:
            loginItem !== null &&
            loginItem.openAtLogin &&
            (process.platform !== 'win32' || loginItem.executableWillLaunchAtLogin),
        fileRoot: getFileRoot(),
        dataDir: getAppDataDir(),
        defaultFileRoot: getDefaultFileRoot(),
        versionControl: readRaw().versionControl === true,
        showHiddenFiles: readRaw().showHiddenFiles === true,
        autoSave: readRaw().autoSave === true,
        wrapFileTabs: readRaw().wrapFileTabs !== false,
        // 界面动效默认开启（缺省视为开启，仅显式关闭时生效）
        motionEnabled: readRaw().motionEnabled !== false,
        // 编辑器字体大小（容错：非数字 / 越界时回退默认）
        editorFontSize: clampEditorFontSize(readRaw().editorFontSize),
        editorPairs: getEditorPairs(),
        // 全局字体族名（空字符串 = 跟随默认字体栈；仅覆盖 --font-sans，编辑器不受影响）
        fontFamily: readRawFontFamily(),
        // 知识库自动维护默认开启（缺省视为开启）
        kbAutoMaintain: readRaw().kbAutoMaintain !== false,
        // 知识库本地模型空闲卸载（嵌入 / 改写 / 重排共用，0 = 常驻不卸载）
        kbIdleUnloadMin: getKbIdleUnloadMin(),
        // 检索增强参数（默认值 + 字段级容错，见 RAG 包 config）
        kbRetrievalConfig: getKbRetrievalConfig(),
        // AI 记忆：启用与自动维护默认开启，合并阈值跟随记忆模块默认值
        aiMemoryEnabled: readRaw().aiMemoryEnabled !== false,
        memoryAutoMaintain: readRaw().memoryAutoMaintain !== false,
        memoryMergeThreshold: clampMergeThreshold(readRaw().memoryMergeThreshold),
        // MCP 服务默认开启（外部 AI 工具接入通道，可在「设置 → MCP 服务」关闭）
        mcpEnabled: readRaw().mcpEnabled !== false,
        // Laya 模型 API 默认关闭（本地推理服务，按需开启后供外部程序调用）
        layaApiEnabled: readRaw().layaApiEnabled === true,
        // 局域网传输设置（默认值 + 有界校验，见 getTransferSettings）
        transfer: getTransferSettings(),
        // 浏览器操作设置（默认关闭；开启后才注入 browser_* 工具，见 getBrowserSettings）
        browser: getBrowserSettings()
    }
}

/**
 * 判断当前应用是否可以管理系统登录自启。
 *
 * @returns 仅打包后的 Windows 与 macOS 应用可管理登录自启
 * @author xiangwei
 */
function isOpenAtLoginSupported(): boolean {
    return (
        app?.isPackaged === true && (process.platform === 'win32' || process.platform === 'darwin')
    )
}

/**
 * 设置系统登录自启，并读取系统实际状态确认结果。
 *
 * @param enabled 是否开启登录自启
 * @returns 更新后的应用设置
 * @throws 入参非法、环境不支持或系统未应用设置时抛出异常
 * @author xiangwei
 */
export function setOpenAtLogin(enabled: boolean): AppSettings {
    if (typeof enabled !== 'boolean') {
        throw new Error('开机自启开关必须为布尔值')
    }
    if (!isOpenAtLoginSupported()) {
        throw new Error('开机自启仅支持安装后的 Windows 或 macOS 应用')
    }
    app.setLoginItemSettings(
        process.platform === 'win32'
            ? { openAtLogin: enabled, enabled, path: process.execPath, args: [] }
            : { openAtLogin: enabled }
    )
    const settings = getSettings()
    if (settings.openAtLogin !== enabled) {
        throw new Error('系统未应用开机自启设置，请检查系统权限后重试')
    }
    return settings
}

/** 浏览器操作默认设置（工具随 MCP 服务开关启用；浏览器实例由工具调用懒启动） */
export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
    channel: 'auto',
    headless: false,
    profileDir: '',
    layaIdleUnloadMin: 10,
    allowEvaluate: false
}

/** Laya 空闲卸载分钟数上限 */
const BROWSER_IDLE_UNLOAD_MAX = 1440

/**
 * 读取浏览器操作设置（字段级容错 + 有界校验）
 *
 * @returns 浏览器设置（缺省 / 损坏字段回退默认值）
 */
export function getBrowserSettings(): BrowserSettings {
    const raw = readRaw().browser
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ...DEFAULT_BROWSER_SETTINGS }
    }
    const source = raw as Record<string, unknown>
    return {
        channel:
            source.channel === 'chrome' || source.channel === 'msedge' ? source.channel : 'auto',
        headless:
            typeof source.headless === 'boolean'
                ? source.headless
                : DEFAULT_BROWSER_SETTINGS.headless,
        profileDir: typeof source.profileDir === 'string' ? source.profileDir.trim() : '',
        layaIdleUnloadMin: Math.round(
            clampNumber(
                source.layaIdleUnloadMin,
                0,
                BROWSER_IDLE_UNLOAD_MAX,
                DEFAULT_BROWSER_SETTINGS.layaIdleUnloadMin
            )
        ),
        allowEvaluate:
            typeof source.allowEvaluate === 'boolean'
                ? source.allowEvaluate
                : DEFAULT_BROWSER_SETTINGS.allowEvaluate
    }
}

/**
 * 更新浏览器操作设置（字段级合并写入）
 *
 * @param patch 设置补丁
 * @returns 更新后的浏览器设置
 */
export function setBrowserSettings(patch: Partial<BrowserSettings>): BrowserSettings {
    const current = getBrowserSettings()
    const next: BrowserSettings = { ...current }
    if (patch.channel !== undefined) {
        next.channel =
            patch.channel === 'chrome' || patch.channel === 'msedge' ? patch.channel : 'auto'
    }
    if (patch.headless !== undefined) {
        next.headless = patch.headless
    }
    if (patch.profileDir !== undefined) {
        next.profileDir = patch.profileDir.trim()
    }
    if (patch.layaIdleUnloadMin !== undefined) {
        next.layaIdleUnloadMin = Math.round(
            clampNumber(
                patch.layaIdleUnloadMin,
                0,
                BROWSER_IDLE_UNLOAD_MAX,
                current.layaIdleUnloadMin
            )
        )
    }
    if (patch.allowEvaluate !== undefined) {
        next.allowEvaluate = patch.allowEvaluate
    }
    writeRaw({ browser: next })
    return next
}

/**
 * 读取局域网传输设置（字段级容错 + 有界校验）
 *
 * @returns 传输设置（缺省 / 损坏字段回退默认值）
 */
export function getTransferSettings(): TransferSettings {
    const raw = readRaw().transfer
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ...DEFAULT_TRANSFER_SETTINGS }
    }
    const source = raw as Record<string, unknown>
    const pin = typeof source.pin === 'string' ? source.pin.replace(/\D/g, '') : ''
    return {
        port: Math.round(
            clampNumber(
                source.port,
                TRANSFER_PORT_MIN,
                TRANSFER_PORT_MAX,
                DEFAULT_TRANSFER_SETTINGS.port
            )
        ),
        // 开关类：仅显式布尔值覆盖默认
        requirePin:
            typeof source.requirePin === 'boolean'
                ? source.requirePin
                : DEFAULT_TRANSFER_SETTINGS.requirePin,
        // PIN 只保留数字并截断到固定长度（未配置时为空串，开启校验前必须设置）
        pin: pin.slice(0, TRANSFER_PIN_LENGTH),
        allowBrowseFileRoot:
            typeof source.allowBrowseFileRoot === 'boolean'
                ? source.allowBrowseFileRoot
                : DEFAULT_TRANSFER_SETTINGS.allowBrowseFileRoot,
        maxUploadMb: Math.round(
            clampNumber(
                source.maxUploadMb,
                TRANSFER_MAX_UPLOAD_MIN,
                TRANSFER_MAX_UPLOAD_MAX,
                DEFAULT_TRANSFER_SETTINGS.maxUploadMb
            )
        ),
        autoStart:
            typeof source.autoStart === 'boolean'
                ? source.autoStart
                : DEFAULT_TRANSFER_SETTINGS.autoStart,
        clipboardWatch:
            typeof source.clipboardWatch === 'boolean'
                ? source.clipboardWatch
                : DEFAULT_TRANSFER_SETTINGS.clipboardWatch,
        autoCleanDays: Math.round(
            clampNumber(
                source.autoCleanDays,
                0,
                TRANSFER_CLEAN_DAYS_MAX,
                DEFAULT_TRANSFER_SETTINGS.autoCleanDays
            )
        )
    }
}

/**
 * 更新局域网传输设置（字段级合并写入）
 *
 * @param patch 设置补丁
 * @returns 更新后的传输设置
 */
export function setTransferSettings(patch: Partial<TransferSettings>): TransferSettings {
    const current = getTransferSettings()
    const next: TransferSettings = { ...current }
    if (patch.port !== undefined) {
        next.port = Math.round(
            clampNumber(patch.port, TRANSFER_PORT_MIN, TRANSFER_PORT_MAX, current.port)
        )
    }
    if (patch.requirePin !== undefined) {
        next.requirePin = patch.requirePin
    }
    if (patch.pin !== undefined) {
        next.pin = patch.pin.replace(/\D/g, '').slice(0, TRANSFER_PIN_LENGTH)
    }
    if (patch.allowBrowseFileRoot !== undefined) {
        next.allowBrowseFileRoot = patch.allowBrowseFileRoot
    }
    if (patch.maxUploadMb !== undefined) {
        next.maxUploadMb = Math.round(
            clampNumber(
                patch.maxUploadMb,
                TRANSFER_MAX_UPLOAD_MIN,
                TRANSFER_MAX_UPLOAD_MAX,
                current.maxUploadMb
            )
        )
    }
    if (patch.autoStart !== undefined) {
        next.autoStart = patch.autoStart
    }
    if (patch.clipboardWatch !== undefined) {
        next.clipboardWatch = patch.clipboardWatch
    }
    if (patch.autoCleanDays !== undefined) {
        next.autoCleanDays = Math.round(
            clampNumber(patch.autoCleanDays, 0, TRANSFER_CLEAN_DAYS_MAX, current.autoCleanDays)
        )
    }
    writeRaw({ transfer: next })
    return next
}

/**
 * 有界数值校验（非数字 / 越界回退默认值，整数项四舍五入）
 *
 * @param value 原始值
 * @param min 下界
 * @param max 上界
 * @param fallback 回退默认值
 * @returns 合法数值
 */
function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback
    }
    return Math.min(Math.max(value, min), max)
}

/**
 * 归一化记忆相似合并阈值（0.5~0.99，越界回退默认）
 *
 * @param value 原始值
 * @returns 合法阈值
 */
function clampMergeThreshold(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return DEFAULT_MEMORY_MERGE_THRESHOLD
    }
    return Math.max(0.5, Math.min(0.99, value))
}

/**
 * 设置 AI 记忆（启用开关 / 自动维护开关 / 合并阈值），返回更新后的设置
 *
 * @param patch 记忆设置补丁
 * @returns 更新后的应用设置
 */
export function setMemorySettings(patch: MemorySettingsPatch): AppSettings {
    const next: Record<string, unknown> = {}
    if (patch.enabled !== undefined) {
        next.aiMemoryEnabled = patch.enabled
    }
    if (patch.autoMaintain !== undefined) {
        next.memoryAutoMaintain = patch.autoMaintain
    }
    if (patch.mergeThreshold !== undefined) {
        next.memoryMergeThreshold = clampMergeThreshold(patch.mergeThreshold)
    }
    writeRaw(next)
    return getSettings()
}

/**
 * 设置 MCP 服务开关，返回更新后的设置
 *
 * @param enabled 是否启用
 * @returns 更新后的应用设置
 */
export function setMcpEnabled(enabled: boolean): AppSettings {
    writeRaw({ mcpEnabled: enabled })
    return getSettings()
}

/**
 * 设置 Laya 模型 API 开关，返回更新后的设置
 *
 * @param enabled 是否启用
 * @returns 更新后的应用设置
 */
export function setLayaApiEnabled(enabled: boolean): AppSettings {
    writeRaw({ layaApiEnabled: enabled })
    return getSettings()
}

/**
 * 校验并设置文件管理根目录
 *
 * 拒绝把程序数据目录或其程序子目录（logs / plugins）作为文件根，
 * 保证用户数据与程序数据分离；目标目录不存在时自动创建。
 *
 * @param path 新根目录绝对路径
 * @returns 更新后的应用设置
 * @throws 路径无效或指向程序数据目录时抛出异常
 */
export function setFileRoot(path: string): AppSettings {
    const trimmed = path.trim()
    if (!trimmed || !isAbsolute(trimmed)) {
        throw new Error('根目录必须是绝对路径')
    }
    const dataDir = resolve(getAppDataDir())
    const root = resolve(trimmed)
    if (root === dataDir) {
        throw new Error('不能把程序数据目录作为文件根目录')
    }
    // 程序数据子目录（logs / plugins）及其内部路径禁止作为文件根
    for (const name of RESERVED_DATA_DIRS) {
        const reserved = resolve(dataDir, name)
        if (root === reserved || root.startsWith(reserved + sep)) {
            throw new Error(`不能把程序数据子目录「${name}」作为文件根目录`)
        }
    }
    // 目录不存在时自动创建；设置文件父目录（data）一并确保存在
    mkdirSync(root, { recursive: true })
    writeRaw({ fileRoot: root })
    cachedRoot = root
    return getSettings()
}

/**
 * 恢复默认文件根目录（data/corex，不存在时自动创建）
 *
 * @returns 更新后的应用设置
 */
export function resetFileRoot(): AppSettings {
    const root = getDefaultFileRoot()
    mkdirSync(root, { recursive: true })
    writeRaw({ fileRoot: root })
    cachedRoot = root
    return getSettings()
}

/**
 * 开启 / 关闭文件版本控制
 *
 * 开启：先确认系统已安装 git，再初始化文件根目录的版本库（含初始版本）；
 * 关闭：移除文件根目录的 .git，丢弃全部版本记录。
 *
 * @param enabled 是否开启
 * @returns 更新后的应用设置
 * @throws 系统未安装 git 或初始化失败时抛出异常
 */
export async function setVersionControl(enabled: boolean): Promise<AppSettings> {
    if (enabled) {
        if (!(await isGitAvailable())) {
            throw new Error('未检测到系统 Git，请先安装 Git 后再开启版本控制')
        }
        await ensureRepo(getFileRoot())
    } else {
        // 关闭：移除根目录的版本控制（.git），版本记录一并删除
        await removeRepo(getFileRoot())
    }
    writeRaw({ versionControl: enabled })
    return getSettings()
}

/**
 * 设置文件管理目录是否显示以 . 开头的隐藏文件
 *
 * 仅持久化开关，不触碰文件系统；文件服务在列目录 / 搜索时按此过滤。
 *
 * @param enabled 是否显示隐藏文件
 * @returns 更新后的应用设置
 */
export function setShowHiddenFiles(enabled: boolean): AppSettings {
    writeRaw({ showHiddenFiles: enabled })
    return getSettings()
}

/**
 * 设置文件页签是否自动保存变更
 *
 * 仅持久化开关，不触碰文件系统；文件视图按此决定隐藏保存按钮并定时 / 失焦自动保存。
 *
 * @param enabled 是否开启自动保存
 * @returns 更新后的应用设置
 */
export function setAutoSave(enabled: boolean): AppSettings {
    writeRaw({ autoSave: enabled })
    return getSettings()
}

/** 保存文件标签栏是否允许换行。 */
export function setWrapFileTabs(enabled: boolean): AppSettings {
    writeRaw({ wrapFileTabs: enabled })
    return getSettings()
}

/**
 * 设置是否启用界面动效
 *
 * 仅持久化开关；渲染层读取后写入 <html data-motion>，弹窗等动效按此启停。
 *
 * @param enabled 是否启用动效
 * @returns 更新后的应用设置
 * @author xiangwei
 */
export function setMotionEnabled(enabled: boolean): AppSettings {
    writeRaw({ motionEnabled: enabled })
    return getSettings()
}

/**
 * 设置编辑器字体大小（像素）
 *
 * 越界值钳制到合法区间；渲染层经 CSS 变量 --editor-font-size 即时生效。
 *
 * @param size 字体大小（像素）
 * @returns 更新后的应用设置
 */
export function setEditorFontSize(size: number): AppSettings {
    writeRaw({ editorFontSize: clampEditorFontSize(size) })
    return getSettings()
}

/** 旧配置未保存配对开关时，三类均默认开启。 */
function getEditorPairs(): EditorPairSettings {
    const options = readRaw().editorPairs as Partial<EditorPairSettings> | undefined
    return {
        brackets: options?.brackets !== false,
        quotes: options?.quotes !== false,
        chinese: options?.chinese !== false
    }
}

/** 持久化编辑器的自动配对选项。 */
export function setEditorPairs(options: EditorPairSettings): AppSettings {
    writeRaw({ editorPairs: options })
    return getSettings()
}

/**
 * 读取全局字体族名（容错：非字符串 / 过长时按默认处理）
 *
 * @returns 字体族名（空字符串 = 跟随默认字体栈）
 */
function readRawFontFamily(): string {
    const raw = readRaw().fontFamily
    return typeof raw === 'string' && raw.trim().length <= FONT_FAMILY_MAX ? raw.trim() : ''
}

/**
 * 设置全局字体族名（空字符串 = 恢复默认字体栈）
 *
 * 只影响 --font-sans（界面字体），编辑器（CodeMirror）固定使用 --font-editor
 * 不受影响；超长值按默认处理。
 *
 * @param family 字体族名（可空，表示恢复默认）
 * @returns 更新后的应用设置
 */
export function setFontFamily(family: string): AppSettings {
    writeRaw({ fontFamily: readRawFontFamilyString(family) })
    return getSettings()
}

/**
 * 归一化待保存的字体族名（trim + 限长）
 *
 * @param family 原始字体族名
 * @returns 归一化后的字体族名（超长回退空串）
 */
function readRawFontFamilyString(family: string): string {
    const trimmed = (family ?? '').trim()
    return trimmed.length <= FONT_FAMILY_MAX ? trimmed : ''
}

/**
 * 把编辑器字体大小钳制到合法区间（非数字回退默认）
 *
 * @param size 原始值（可空）
 * @returns 钳制后的像素值
 */
function clampEditorFontSize(size: unknown): number {
    if (typeof size !== 'number' || !Number.isFinite(size)) {
        return EDITOR_FONT_SIZE_DEFAULT
    }
    return Math.min(EDITOR_FONT_SIZE_MAX, Math.max(EDITOR_FONT_SIZE_MIN, Math.round(size)))
}

/**
 * 设置是否自动维护知识库
 *
 * 仅持久化开关；自动维护的触发 / 取消由 API 层联动维护服务执行。
 *
 * @param enabled 是否开启自动维护
 * @returns 更新后的应用设置
 */
export function setKbAutoMaintain(enabled: boolean): AppSettings {
    writeRaw({ kbAutoMaintain: enabled })
    return getSettings()
}

/**
 * 读取知识库本地模型空闲卸载分钟数（0 = 常驻不卸载）
 *
 * 嵌入 / 改写 / 重排三个模型共用：空闲超过该时长自动释放内存，
 * 下次使用再懒加载。
 *
 * @returns 空闲分钟数（越界 / 损坏回退默认值）
 */
export function getKbIdleUnloadMin(): number {
    return Math.round(
        clampNumber(readRaw().kbIdleUnloadMin, 0, KB_IDLE_UNLOAD_MAX, KB_IDLE_UNLOAD_DEFAULT)
    )
}

/**
 * 设置知识库本地模型空闲卸载分钟数
 *
 * @param minutes 空闲分钟数（0 = 常驻，越界钳制到 0~1440）
 * @returns 更新后的应用设置
 */
export function setKbIdleUnload(minutes: number): AppSettings {
    writeRaw({
        kbIdleUnloadMin: Math.round(
            clampNumber(minutes, 0, KB_IDLE_UNLOAD_MAX, KB_IDLE_UNLOAD_DEFAULT)
        )
    })
    return getSettings()
}

/**
 * 更新知识库检索增强参数
 *
 * 越界值整体拒绝（shared/validate 校验），成功后返回最新设置；
 * 参数变更经配置指纹使旧检索结果缓存自然失效。
 *
 * @param config 新检索参数
 * @returns 更新后的应用设置
 * @throws 任一字段越界时抛出异常（整体回滚）
 */
export function setKbRetrievalConfig(config: KbRetrievalConfig): AppSettings {
    persistRetrievalConfig(config)
    return getSettings()
}

/**
 * 切换智能检索开关（模型重排）
 *
 * 只改 kbRetrievalConfig.smartRetrievalEnabled 一个字段（读取当前配置再覆写），
 * 其余检索参数保持不变；配置指纹随开关变化，旧检索结果缓存自然失效。
 *
 * @param enabled 是否开启智能检索（开启加载 bge-reranker 模型，约 2GB 内存）
 * @returns 更新后的应用设置
 */
export function setSmartRetrieval(enabled: boolean): AppSettings {
    persistRetrievalConfig({
        ...getKbRetrievalConfig(),
        smartRetrievalEnabled: enabled
    })
    return getSettings()
}
