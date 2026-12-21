'use strict'
/**
 * 内置流程插件：目录移动
 *
 * 移动 / 重命名文件或目录到目标路径，目录连同其下全部子文件与子目录一并移动，
 * 目标父目录不存在时自动创建。参数：from（源路径）、to（目标路径）。
 */

/** 目录移动插件定义 */
const moveFilePlugin = {
    key: 'builtin.move-file',
    name: '目录移动',
    version: '1.0.0',
    description: '移动 / 重命名文件或目录，目录连同全部子文件与子目录一并移动',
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
            ctx.fs.move(from, to)
            event.run.log('info', `已移动 ${from} → ${to}`)
            return { ok: true, data: { from, to } }
        } catch (error) {
            event.run.log('error', `移动失败：${messageOf(error)}`)
            return { ok: false, error: `移动失败：${messageOf(error)}` }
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

module.exports = moveFilePlugin
