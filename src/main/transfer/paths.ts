/**
 * 传输路径与文件名规则
 *
 * 手机上传的文件名不可信：先取末段剥离路径、替换 Windows 非法字符、去尾随点
 * 与空格、规避设备保留名，再在同名冲突时自动追加序号（绝不覆盖既有文件）。
 * 手机侧的一切目录浏览与下载只传「根标识 + 相对路径」，由本模块拼接并校验，
 * 绝对路径永不出网。
 */

import { existsSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { getFileRoot } from '../services/settings.service'
import { getTransferDir } from '../utils/app-data-path'

/** 可浏览根标识：transfer 传输目录 / files 文件管理根目录 */
export type TransferRootId = 'transfer' | 'files'

// Windows 非法文件名字符（含路径分隔符，同时阻断目录穿越）；
// 控制字符是刻意匹配的：外部文件名可能携带 \x00-\x1f，必须替换后才能落盘
// eslint-disable-next-line no-control-regex
const ILLEGAL_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g

/** Windows 设备保留名（含带扩展名形式，如 CON.txt） */
const RESERVED_NAMES = new Set([
    'CON',
    'PRN',
    'AUX',
    'NUL',
    'COM1',
    'COM2',
    'COM3',
    'COM4',
    'COM5',
    'COM6',
    'COM7',
    'COM8',
    'COM9',
    'LPT1',
    'LPT2',
    'LPT3',
    'LPT4',
    'LPT5',
    'LPT6',
    'LPT7',
    'LPT8',
    'LPT9'
])

/** 文件名最大字符数（超长截断并保留扩展名） */
const MAX_NAME_LENGTH = 120

/** 同名冲突时的最大追加序号（防御异常目录） */
const MAX_DUPLICATE_INDEX = 999

/** 空文件名占位（清洗后为空时使用） */
const FALLBACK_NAME = '未命名文件'

/**
 * 清洗外部传入的文件名
 *
 * @param raw 原始文件名（可能带路径、非法字符）
 * @returns 可安全落盘的文件名（不含任何路径分隔符）
 */
export function sanitizeFileName(raw: string): string {
    // 取最后一段，剥离客户端可能带上的完整路径
    const last = (raw ?? '').split(/[\\/]/).pop() ?? ''
    let name = last.replace(ILLEGAL_CHARS, '_').trim()
    // Windows 不允许文件名以点或空格结尾
    name = name.replace(/[. ]+$/, '')
    if (!name) {
        return FALLBACK_NAME
    }
    const ext = extname(name)
    let base = ext ? name.slice(0, -ext.length) : name
    if (RESERVED_NAMES.has(base.toUpperCase())) {
        base = `_${base}`
    }
    // 超长截断（保留扩展名，留出同名序号的空间）
    const limit = Math.max(1, MAX_NAME_LENGTH - ext.length - 8)
    if (base.length > limit) {
        base = base.slice(0, limit)
    }
    return `${base}${ext}`
}

/**
 * 在目标目录下解析一个不冲突的落盘路径（同名自动追加序号）
 *
 * @param dir 目标目录绝对路径
 * @param name 已清洗的文件名
 * @returns 不冲突的绝对路径
 * @throws 同名文件过多时抛出异常
 */
export function resolveUniqueName(dir: string, name: string): string {
    const first = resolve(dir, name)
    if (!existsSync(first)) {
        return first
    }
    const ext = extname(name)
    const base = ext ? name.slice(0, -ext.length) : name
    for (let index = 1; index <= MAX_DUPLICATE_INDEX; index++) {
        const candidate = resolve(dir, `${base} (${index})${ext}`)
        if (!existsSync(candidate)) {
            return candidate
        }
    }
    throw new Error('同名文件过多，请先清理传输目录')
}

/**
 * 获取根标识对应的绝对路径
 *
 * @param root 根标识
 * @returns 根目录绝对路径
 */
export function getRootPath(root: TransferRootId): string {
    return root === 'files' ? getFileRoot() : getTransferDir()
}

/**
 * 把「根标识 + 相对路径」解析为受控的绝对路径
 *
 * 逐段拒绝 `..`，拼接后再做前缀校验，双重防止目录穿越。
 *
 * @param root 根标识
 * @param relPath 相对路径（`/` 分隔，空串表示根目录）
 * @returns 绝对路径
 * @throws 路径非法时抛出异常
 */
export function resolveUnderRoot(root: TransferRootId, relPath: string): string {
    const rootPath = resolve(getRootPath(root))
    const segments = (relPath ?? '')
        .split('/')
        .filter((segment) => segment.length > 0 && segment !== '.')
    if (segments.some((segment) => segment === '..')) {
        throw new Error('路径非法')
    }
    const target = resolve(rootPath, ...segments)
    if (target !== rootPath && !target.startsWith(rootPath + sep)) {
        throw new Error('路径非法')
    }
    return target
}

/**
 * 计算相对路径（用于把绝对路径回传给手机侧，绝不暴露真实磁盘路径）
 *
 * @param root 根标识
 * @param absPath 绝对路径
 * @returns 相对路径（`/` 分隔，位于根之外时返回空串）
 */
export function toRelativePath(root: TransferRootId, absPath: string): string {
    const rootPath = resolve(getRootPath(root))
    const target = resolve(absPath)
    if (target === rootPath) {
        return ''
    }
    if (!target.startsWith(rootPath + sep)) {
        return ''
    }
    return target
        .slice(rootPath.length + 1)
        .split(sep)
        .join('/')
}
