/**
 * 分发包内置插件
 *
 * 内置插件（仅流程 flow 类型）外部化为插件包随程序分发：
 * - 开发 / 测试环境：项目根 plugins/ 目录
 * - 打包后：resources/plugins（electron-builder extraResources）
 *
 * 首次启动（或本地版本落后于分发包版本）时自动复制到数据目录 plugins/，
 * 补齐「内置插件随程序分发自动导入」语义。复制覆盖视为程序升级的一部分。
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** 分发包插件目录下的模板目录前缀（不随包导入） */
const TEMPLATE_PREFIX = '_'

/** 内置插件标记：随分发包自动导入的插件写 source='builtin' */
export const BUNDLED_SOURCE = 'builtin'

/** 分发包插件 key 集合缓存（ensureBuiltinPlugins 扫描后填充，来源判定用） */
let cachedBundledKeys: Set<string> | null = null

/**
 * 查询分发包插件 key 集合（同步，未扫描时返回空集）
 *
 * 用于 plugins 表来源判定：分发包自动导入的插件写 source='builtin'，
 * 手动导入的写 'external'（插件管理页区分「内置」/「外部」徽章）。
 *
 * @returns 分发包插件 key 集合
 */
export function getBundledPluginKeys(): Set<string> {
    return cachedBundledKeys ?? new Set()
}

/**
 * 解析插件包 manifest（解析失败返回 null）
 *
 * @param dir 插件包目录
 * @returns 完整 manifest 对象（含 key / version 校验）
 */
function readBundledManifest(dir: string): Record<string, unknown> | null {
    const manifestPath = join(dir, 'manifest.json')
    if (!existsSync(manifestPath)) {
        return null
    }
    try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>
        if (typeof manifest.key !== 'string' || typeof manifest.version !== 'string') {
            return null
        }
        return manifest
    } catch {
        return null
    }
}

/**
 * 定位分发包插件目录
 *
 * @returns 分发包插件目录绝对路径
 */
export async function getBundledPluginsDir(): Promise<string> {
    try {
        const { app } = await import('electron')
        // 打包后：resources/plugins；开发模式：应用根目录 plugins/
        return app.isPackaged
            ? join(process.resourcesPath, 'plugins')
            : join(app.getAppPath(), 'plugins')
    } catch {
        // 纯 Node 环境（测试 / verify 脚本）：项目根 plugins/
        return join(process.cwd(), 'plugins')
    }
}

/**
 * 比较语义化版本号（1.0.0 < 1.0.1 < 1.1.0）
 *
 * @param a 版本 A
 * @param b 版本 B
 * @returns a < b 为负，相等为 0，a > b 为正
 */
function compareVersions(a: string, b: string): number {
    const pa = a.split('.').map((item) => parseInt(item, 10) || 0)
    const pb = b.split('.').map((item) => parseInt(item, 10) || 0)
    const length = Math.max(pa.length, pb.length)
    for (let i = 0; i < length; i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
        if (diff !== 0) {
            return diff
        }
    }
    return 0
}

/**
 * 确保分发包内置插件已导入到数据目录
 *
 * 对每个分发包插件：本地缺失（或本地版本落后于分发包版本）时覆盖复制。
 * 模板目录（_ 前缀）跳过。返回导入 / 更新数量。
 *
 * @param targetDir 数据目录插件根（getAppDataPath('plugins')）
 * @returns 导入或更新的插件数
 */
export async function ensureBuiltinPlugins(targetDir: string): Promise<number> {
    const bundledDir = await getBundledPluginsDir()
    if (!existsSync(bundledDir)) {
        return 0
    }
    let count = 0
    // 重新扫描分发包 key 集合（来源判定用）
    const keys = new Set<string>()
    for (const entry of readdirSync(bundledDir, { withFileTypes: true })) {
        // 只导入插件包目录；模板目录（_ 前缀）与文件跳过
        if (!entry.isDirectory() || entry.name.startsWith(TEMPLATE_PREFIX)) {
            continue
        }
        const sourceDir = join(bundledDir, entry.name)
        const bundled = readBundledManifest(sourceDir)
        if (!bundled) {
            continue
        }
        // 只有流程（flow）插件随分发包自动导入（内置）；
        // 内嵌插件（embed）只能是外部插件，即使目录出现在 plugins/ 下也不自动导入
        if ((bundled.type ?? 'flow') !== 'flow') {
            continue
        }
        // manifest 解析为宽松对象，key 转字符串（防 unknown 类型污染集合）
        keys.add(String(bundled.key))
        const target = join(targetDir, entry.name)
        const local = existsSync(join(target, 'manifest.json')) ? readBundledManifest(target) : null
        // 覆盖条件：本地缺失、本地版本落后于分发包、或 manifest 内容与分发包不一致
        // （内容比对保证格式 / 配置变更即使版本号不变也能同步，
        //   如旧 requires 格式升级为新 permissions 格式，避免旧插件残留导致新能力不生效）
        const contentChanged = local !== null && JSON.stringify(local) !== JSON.stringify(bundled)
        if (
            !local ||
            compareVersions(String(local.version), String(bundled.version)) < 0 ||
            contentChanged
        ) {
            mkdirSync(targetDir, { recursive: true })
            if (existsSync(target)) {
                rmSync(target, { recursive: true, force: true })
            }
            cpSync(sourceDir, target, { recursive: true })
            count++
        }
    }
    cachedBundledKeys = keys
    return count
}
