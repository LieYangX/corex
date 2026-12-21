'use strict'
/**
 * 内置流程插件：创建目录
 *
 * 在数据目录内创建目录（多级路径自动创建）。参数：path（目录地址）。
 * 文件能力经 ctx.fs（需 fs:write 权限，路径锚定数据目录）。
 */

/** 创建目录插件定义 */
const mkdirPlugin = {
    key: 'builtin.mkdir',
    name: '创建目录',
    version: '1.0.0',
    description: '在数据目录下创建目录，多级路径自动创建',
    type: 'flow',
    permissions: ['fs:read', 'fs:write'],

    handle: (event, ctx) => {
        const path = String(event.binding.params.path ?? '')
        if (!path.trim()) {
            return { ok: false, error: '缺少参数：目录地址' }
        }
        if (!ctx.fs) {
            return { ok: false, error: '缺少 fs:write 权限' }
        }
        try {
            ctx.fs.mkdir(path)
            event.run.log('info', `已创建目录：${path}`)
            return { ok: true }
        } catch (error) {
            event.run.log('error', `创建目录失败：${messageOf(error)}`)
            return { ok: false, error: `创建目录失败：${messageOf(error)}` }
        }
    }
}

/**
 * 提取异常信息
 *
 * @param {unknown} error 异常
 * @returns {string} 异常信息字符串
 */
function messageOf(error) {
    return error instanceof Error ? error.message : String(error)
}

module.exports = mkdirPlugin
