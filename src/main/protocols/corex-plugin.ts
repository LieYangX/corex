/**
 * corex-plugin:// 自定义协议：内嵌插件页面静态资源通道
 *
 * 内嵌插件自带独立页面（manifest.page，如 web/index.html），渲染层二级页面
 * 以 iframe 加载 corex-plugin://<插件目录名>/web/index.html，主进程在这里
 * 从数据目录 plugins/<插件目录名>/ 读取文件返回。
 *
 * 越界防护：host 必须是已安装插件目录名（含 manifest.json），资源必须是
 * 插件目录内的白名单扩展名文件，任何 .. / 绝对路径 / 非白名单扩展名一律 403。
 *
 * 生命周期：scheme 特权注册必须在 app ready 之前，handler 注册在 ready 之后。
 */

import { existsSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, net, protocol } from 'electron'
import { PLUGIN_PAGE_ALLOWED_EXTENSIONS, PLUGIN_PAGE_SCHEME } from '@shared/constants'
import { logger } from '../utils/logger'
import { getAppDataPath } from '../utils/app-data-path'

/** 插件目录名合法字符（与 manifest key 一致，禁止路径分隔符与上跳） */
const PLUGIN_DIR_PATTERN = /^[A-Za-z0-9_.-]+$/

/** 插件清单文件名（存在即视为已安装插件） */
const MANIFEST_FILE = 'manifest.json'

/** 页面 SDK 的虚拟 host（corex-plugin://__sdk__/kit.js 指向随包 SDK 目录） */
const SDK_HOST = '__sdk__'

/** SDK 目录名（随包 resources/plugins/_sdk，开发态为项目 plugins/_sdk） */
const SDK_DIR_NAME = '_sdk'

/**
 * 解析随包 SDK 目录绝对路径
 *
 * @returns SDK 目录绝对路径
 */
function resolveSdkDir(): string {
    const base = app.isPackaged ? process.resourcesPath : app.getAppPath()
    return join(base, 'plugins', SDK_DIR_NAME)
}

/**
 * 注册协议特权（app ready 前调用，仅一次）
 *
 * standard + secure：按 URL 规范解析 host/path，且被视为安全上下文
 * （插件页面可用 localStorage / crypto 等能力）；supportFetchAPI 允许页面内 fetch。
 */
export function registerPluginPageScheme(): void {
    protocol.registerSchemesAsPrivileged([
        {
            scheme: PLUGIN_PAGE_SCHEME,
            privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
        }
    ])
}

/**
 * 解析请求 URL 对应的插件静态文件绝对路径
 *
 * @param requestUrl 请求地址
 * @returns 文件绝对路径（非法请求返回 null）
 */
function resolvePluginFile(requestUrl: string): string | null {
    const url = new URL(requestUrl)
    if (url.host === SDK_HOST) {
        return resolveSdkFile(url.pathname)
    }
    const dirName = url.host
    // host 必须是已安装插件目录名，避免任意目录读取
    if (!dirName || !PLUGIN_DIR_PATTERN.test(dirName)) {
        return null
    }
    const pluginRoot = resolve(getAppDataPath('plugins'), dirName)
    if (!existsSync(join(pluginRoot, MANIFEST_FILE))) {
        return null
    }
    // pathname 去掉首斜杠即插件目录内的相对路径
    const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    if (!relPath) {
        return null
    }
    const filePath = resolve(pluginRoot, relPath)
    // 越界防护：目标必须落在插件目录内（resolve 已归一化 .. 与绝对路径）
    if (filePath !== pluginRoot && !filePath.startsWith(pluginRoot + sep)) {
        return null
    }
    // 扩展名白名单：插件页面只可能加载静态资源
    if (!PLUGIN_PAGE_ALLOWED_EXTENSIONS.includes(extname(filePath).toLowerCase())) {
        return null
    }
    return filePath
}

/**
 * 解析 SDK 静态文件绝对路径（corex-plugin://__sdk__/<file>）
 *
 * 只允许白名单扩展名，且必须落在随包 SDK 目录内。
 *
 * @param pathname 请求路径
 * @returns 文件绝对路径（非法请求返回 null）
 */
function resolveSdkFile(pathname: string): string | null {
    const sdkRoot = resolve(resolveSdkDir())
    const relPath = decodeURIComponent(pathname).replace(/^\/+/, '')
    if (!relPath) {
        return null
    }
    const filePath = resolve(sdkRoot, relPath)
    if (filePath !== sdkRoot && !filePath.startsWith(sdkRoot + sep)) {
        return null
    }
    if (!PLUGIN_PAGE_ALLOWED_EXTENSIONS.includes(extname(filePath).toLowerCase())) {
        return null
    }
    return filePath
}

/**
 * 注册协议处理（app ready 后调用）
 *
 * 命中则按 file: URL 走网络栈读取（自动推断 Content-Type），
 * 未命中统一 403，避免向渲染层泄露目录结构。
 * SDK 资源额外带 CORS 头，方便插件页面以 fetch 方式读取。
 */
export function registerPluginPageHandler(): void {
    protocol.handle(PLUGIN_PAGE_SCHEME, async (request) => {
        try {
            const isSdk = new URL(request.url).host === SDK_HOST
            const filePath = resolvePluginFile(request.url)
            if (!filePath || !existsSync(filePath)) {
                return new Response('插件页面资源不存在', { status: 404 })
            }
            const response = await net.fetch(pathToFileURL(filePath).toString())
            const headers = new Headers(response.headers)
            // 插件页面与 SDK 都是本地文件：禁缓存，避免改了页面 / SDK 后仍加载旧版本
            headers.set('Cache-Control', 'no-store')
            if (isSdk) {
                headers.set('Access-Control-Allow-Origin', '*')
            }
            return new Response(response.body, { status: response.status, headers })
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error)
            logger.error(`corex-plugin 协议读取失败：${message}`)
            return new Response('读取失败', { status: 500 })
        }
    })
}
