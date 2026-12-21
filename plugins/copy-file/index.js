'use strict'
/**
 * 内置流程插件：文件复制
 *
 * 复制文件或目录到目标路径，目录连同其下全部子文件与子目录一并复制，
 * 目标父目录不存在时自动创建。参数：from（源路径）、to（目标路径）。
 */

/** 文件复制插件定义 */
const copyFilePlugin = {
    key: 'builtin.copy-file',
    name: '文件复制',
    version: '1.0.0',
    description: '复制文件或目录，目录连同全部子文件与子目录一并复制',
    type: 'flow',
    permissions: ['fs:read', 'fs:write'],

    handle: (event, ctx) => {
        const from = String(event.binding.params.from ?? '')
        const to = String(event.binding.params.to ?? '')
        if (!from.trim() || !to.trim()) {
            return { ok: false, error: '缺少参数：源路径 / 目标路径' }
        }
        if (!ctx.fs) {
            return { ok: false, error: '缺少 fs:write 权限' }
        }
        try {
            ctx.fs.copy(from, to)
            event.run.log('info', `已复制 ${from} → ${to}`)
            return { ok: true, data: { from, to } }
        } catch (error) {
            event.run.log('error', `复制失败：${messageOf(error)}`)
            return { ok: false, error: `复制失败：${messageOf(error)}` }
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

module.exports = copyFilePlugin
