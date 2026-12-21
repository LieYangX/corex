'use strict'
/**
 * 内置流程插件：创建文件
 *
 * 在数据目录内创建文件并写入内容（父目录不存在时自动创建，已存在跳过）。
 * 参数：path（文件路径）、content（文件内容）。
 */

/** 创建文件插件定义 */
const writeFilePlugin = {
    key: 'builtin.write-file',
    name: '创建文件',
    version: '1.0.0',
    description: '在应用数据目录下创建文件并写入内容，文件已存在时跳过创建，父目录不存在时自动创建',
    type: 'flow',
    permissions: ['fs:read', 'fs:write'],

    handle: (event, ctx) => {
        const path = String(event.binding.params.path ?? '')
        if (!path.trim()) {
            return { ok: false, error: '缺少参数：文件路径' }
        }
        if (!ctx.fs) {
            return { ok: false, error: '缺少 fs:write 权限' }
        }
        try {
            // 文件已存在时不重复创建（避免覆盖既有内容）
            if (ctx.fs.exists(path)) {
                event.run.log('info', `文件已存在，跳过创建：${path}`)
                return { ok: true }
            }
            // 父目录不存在时先自动创建
            const dir = dirnameOf(path)
            if (dir) {
                ctx.fs.mkdir(dir)
            }
            const content = String(event.binding.params.content ?? '')
            ctx.fs.writeText(path, content)
            event.run.log('info', `已创建文件：${path}`)
            return { ok: true }
        } catch (error) {
            event.run.log('error', `创建文件失败：${messageOf(error)}`)
            return { ok: false, error: `创建文件失败：${messageOf(error)}` }
        }
    }
}

/**
 * 取相对路径的父目录（无父目录返回空串）
 *
 * @param {string} relPath 相对路径
 * @returns {string} 父目录
 */
function dirnameOf(relPath) {
    const index = relPath.lastIndexOf('/')
    if (index <= 0) {
        return ''
    }
    return relPath.slice(0, index)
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

module.exports = writeFilePlugin
