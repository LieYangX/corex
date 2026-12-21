/**
 * 文件路径 / 大小通用工具
 * 文件管理视图（目录树、多标签编辑）共用的纯函数，与具体视图解耦。
 */
import type { FileEntry } from '@shared/types'

/**
 * 格式化文件大小
 *
 * @param size 字节数
 * @returns 人类可读大小
 */
export function formatSize(size: number): string {
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
    return `${(size / 1024 / 1024).toFixed(1)} MB`
}

const fileDateFormat = new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'medium'
})

/** 为目录树悬浮提示格式化本地时间，不把未知时间显示为 1970 年。 */
export function fileEntryTooltip(entry: FileEntry): string {
    const mtime = Date.parse(entry.mtime)
    const birthtime = Date.parse(entry.birthtime ?? '')
    return [
        `${entry.is_dir ? '目录' : '文件'}：${entry.name}`,
        `路径：${entry.path}`,
        `创建时间：${Number.isFinite(birthtime) ? fileDateFormat.format(birthtime) : '未知'}`,
        `修改时间：${Number.isFinite(mtime) ? fileDateFormat.format(mtime) : '未知'}`,
        ...(!entry.is_dir && Number.isFinite(mtime) ? [`大小：${formatSize(entry.size)}`] : [])
    ].join('\n')
}

/**
 * 取父目录路径
 *
 * @param path 绝对路径
 * @returns 父目录路径（根时返回空串）
 */
export function parentDir(path: string): string {
    const sepIndex = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
    return path.slice(0, sepIndex)
}

/**
 * 取路径末尾名称（文件名或目录名）
 *
 * @param path 绝对路径
 * @returns 名称
 */
export function baseName(path: string): string {
    const sepIndex = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
    return path.slice(sepIndex + 1)
}

/**
 * 取文件扩展名（含点，如 .md；无扩展名或点开头的隐藏文件返回空串）
 *
 * @param name 文件名
 * @returns 扩展名（含点）或空串
 */
export function extname(name: string): string {
    const index = name.lastIndexOf('.')
    return index > 0 ? name.slice(index) : ''
}

/**
 * 拼接路径（沿用父目录的分隔符风格）
 *
 * @param dir 目录路径
 * @param name 名称
 * @returns 拼接后的路径
 */
export function joinPath(dir: string, name: string): string {
    const sep = dir.includes('\\') ? '\\' : '/'
    return `${dir}${sep}${name}`
}

/**
 * 把旧路径前缀替换为新前缀（重命名后同步标签 / 浏览目录等引用）
 *
 * @param path 待调整的路径
 * @param oldPath 旧路径
 * @param newPath 新路径
 * @returns 调整后的路径
 */
export function remapPath(path: string, oldPath: string, newPath: string): string {
    if (path === oldPath) return newPath
    const sep = oldPath.includes('\\') ? '\\' : '/'
    return path.startsWith(oldPath + sep) ? newPath + path.slice(oldPath.length) : path
}
