'use strict'
/**
 * 内置流程插件：打开目录
 *
 * 在系统文件管理器中打开应用数据目录下的指定路径（越界路径由 fs 能力拒绝）。
 * 参数：path（目录路径）。
 */

/** 打开目录插件定义 */
const openDirPlugin = {
    key: 'builtin.open-dir',
    name: '打开目录',
    version: '1.0.0',
    description: '在系统文件管理器中打开应用数据目录下的指定目录',
    type: 'flow',
    permissions: ['fs:read', 'system'],

    handle: (event, ctx) => {
        const path = String(event.binding.params.path ?? '')
        if (!path.trim()) {
            return { ok: false, error: '缺少参数：目录路径' }
        }
        if (!ctx.fs) {
            return { ok: false, error: '缺少 fs:read 权限' }
        }
        try {
            ctx.fs.openDir(path)
            event.run.log('info', `已打开目录：${path}`)
            return { ok: true }
        } catch (error) {
            event.run.log('error', `打开目录失败：${messageOf(error)}`)
            return { ok: false, error: `打开目录失败：${messageOf(error)}` }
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

module.exports = openDirPlugin
