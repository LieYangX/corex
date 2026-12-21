'use strict'
/**
 * CoreX 插件开发 SDK
 *
 * 无第三方依赖的纯工具集（文件名解析、SQL 转义、执行日志收集器、插件定义自检）。
 * 使用方式：把本文件复制到你的插件包目录（脚手架生成的包已内置），
 * 与插件代码一同随包分发。
 *
 * 重要约定：
 * - 本 SDK 只含「无状态工具」，不带任何能力
 * - 程序能力（业务接口 / 文件 / 网络 / 数据库 / 设置）一律通过插件上下文
 *   ctx.program / ctx.fs / ctx.http / ctx.db / ctx.config 访问（需在 manifest 声明对应权限）
 * - 外部 HTTP 请求请用 ctx.program.http（需 http 权限），不要自行实现
 */

/** 插件 key 合法字符 */
const KEY_PATTERN = /^[A-Za-z0-9_.-]+$/

/**
 * 插件定义自检：校验插件对象形状（缺 key / 入口函数时报中文错误）
 *
 * 用法：module.exports = definePlugin({ ... })
 * 与 manifest 的 key / type / entryFn 一致时可提前发现拼写错误。
 *
 * @param {object} def 插件定义对象
 * @returns {object} 原样返回（供 module.exports 直接使用）
 */
function definePlugin(def) {
    if (!def || typeof def !== 'object') {
        throw new Error('插件定义必须是对象')
    }
    if (typeof def.key !== 'string' || !KEY_PATTERN.test(def.key)) {
        throw new Error(`插件 key 非法：${def.key}（仅允许字母数字 . _ -）`)
    }
    if (typeof def.name !== 'string' || !def.name) {
        throw new Error('插件缺少 name 字段')
    }
    if (typeof def.version !== 'string' || !def.version) {
        throw new Error('插件缺少 version 字段')
    }
    // 入口函数契约：flow → handle，embed → invoke
    const entryFn = def.type === 'embed' ? 'invoke' : 'handle'
    if (typeof def[entryFn] !== 'function') {
        throw new Error(`插件类型「${def.type ?? 'flow'}」缺少 ${entryFn} 函数`)
    }
    return def
}

/**
 * 从 Content-Disposition 响应头解析文件名
 * 支持 filename*=UTF-8''（RFC 5987）与 filename="..."（RFC 6266）两种格式。
 *
 * @param {string | string[] | undefined} value 响应头值
 * @returns {string} 文件名（无法解析返回空串）
 */
function parseDispositionFileName(value) {
    if (!value) {
        return ''
    }
    const header = Array.isArray(value) ? value.join(';') : value
    const starMatch = header.match(/filename\*=UTF-8''([^;]+)/i)
    if (starMatch) {
        try {
            return decodeURIComponent(starMatch[1].trim())
        } catch {
            return starMatch[1].trim()
        }
    }
    const plainMatch = header.match(/filename="?([^";]+)"?/i)
    return plainMatch?.[1]?.trim() ?? ''
}

/**
 * 按 Content-Type 推断文件扩展名（下载接口无文件名时兜底）
 *
 * @param {string} contentType Content-Type 响应头
 * @returns {string} 扩展名（含点，缺省 .json）
 */
function inferExt(contentType) {
    if (contentType.includes('zip')) return '.zip'
    if (contentType.includes('xml')) return '.xml'
    if (contentType.includes('text')) return '.txt'
    return '.json'
}

/**
 * SQL 字符串转义（单引号翻倍，null / undefined 输出 null 关键字）
 *
 * @param {unknown} value 值
 * @returns {string} 转义后的 SQL 字面量
 */
function escapeSql(value) {
    if (value === null || value === undefined) {
        return 'null'
    }
    return `'${String(value).replace(/'/g, "''")}'`
}

/**
 * 创建执行日志收集器
 *
 * 统一插件执行日志与返回结构，减少样板代码：
 *
 *   const log = createLogger()
 *   log.info('开始处理')
 *   if (bad) return log.fail('出错了')
 *   return log.ok({ result: '...' })   // { ok: true, data: { result: '...', messages: [...] } }
 *
 * @returns {{
 *   messages: string[],
 *   info: (message: string) => void,
 *   warn: (message: string) => void,
 *   error: (message: string) => void,
 *   ok: (data?: object) => {ok: true, data: object},
 *   fail: (error: string) => {ok: false, error: string}
 * }} 日志收集器
 */
function createLogger() {
    const messages = []
    return {
        messages,
        info(message) {
            messages.push(`[信息] ${message}`)
        },
        warn(message) {
            messages.push(`[警告] ${message}`)
        },
        error(message) {
            messages.push(`[错误] ${message}`)
        },
        ok(data) {
            return { ok: true, data: { ...(data ?? {}), messages } }
        },
        fail(error) {
            return { ok: false, error }
        }
    }
}

module.exports = {
    definePlugin,
    parseDispositionFileName,
    inferExt,
    escapeSql,
    createLogger
}
