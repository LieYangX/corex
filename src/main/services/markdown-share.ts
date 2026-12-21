import {
    lstat,
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rm,
    rmdir,
    stat,
    writeFile
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { getAppDataPath } from '../utils/app-data-path'
import { resolveAllowedPath } from '../utils/path-anchor'
import { readTextFile, writeFilesToClipboard } from './file.service'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 24 * 1024 * 1024
const IMAGE_MIMES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.avif': 'image/avif',
    '.apng': 'image/apng'
}

const SHARE_PREFIX = 'markdown-share-'
const SHARE_MARKER = '.corex-share.json'
const SHARE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** 清理过期分享副本，只删除标记中登记的文件。 */
async function cleanOldShares(root: string): Promise<void> {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith(SHARE_PREFIX)) continue
        const dir = join(root, entry.name)
        const marker = join(dir, SHARE_MARKER)
        try {
            const info = await lstat(marker)
            if (!info.isFile() || Date.now() - info.mtimeMs < SHARE_RETENTION_MS) continue
            const name: unknown = JSON.parse(await readFile(marker, 'utf8'))
            if (typeof name !== 'string' || basename(name) !== name || extname(name) !== '.md')
                continue
            await rm(join(dir, name), { force: true })
            await rm(marker, { force: true })
            await rmdir(dir).catch(() => {})
        } catch {
            // 清理失败不影响新的分享。
        }
    }
}

/** 将 Markdown 中的本地图片内嵌到分享副本，并复制文件到剪贴板。 */
export async function shareMarkdown(path: string, content?: string): Promise<void> {
    if (!['.md', '.markdown'].includes(extname(path).toLowerCase()))
        throw new Error('仅支持分享 Markdown 文件')
    const disk = await readTextFile(path)
    const source = content ?? disk.text
    if (source.length > 10_000_000) throw new Error('文档超过大小上限')
    let total = 0
    const cache = new Map<string, string>()
    async function convert(raw: string): Promise<string> {
        if (/^(https?:|data:image\/)/i.test(raw)) return raw
        if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw))
            throw new Error('不支持的图片地址')
        const full = resolveAllowedPath(isAbsolute(raw) ? raw : resolve(dirname(path), raw))
        const cached = cache.get(full)
        if (cached) return cached
        const mime = IMAGE_MIMES[extname(full).toLowerCase()]
        if (!mime) throw new Error(`不支持的图片格式：${raw}`)
        const info = await stat(full)
        if (!info.isFile() || info.size > MAX_IMAGE_BYTES || total + info.size > MAX_TOTAL_BYTES)
            throw new Error(`图片超过大小上限：${raw}`)
        const bytes = await readFile(full)
        if (bytes.length > MAX_IMAGE_BYTES || total + bytes.length > MAX_TOTAL_BYTES)
            throw new Error(`图片超过大小上限：${raw}`)
        total += bytes.length
        const value = `data:${mime};base64,${bytes.toString('base64')}`
        cache.set(full, value)
        return value
    }
    const lines = source.split(/(?<=\n)/)
    const references = new Map<string, string>()
    const refKey = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase()
    let definitionFence = ''
    for (const line of lines) {
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
        if (
            marker &&
            (!definitionFence ||
                (marker[0] === definitionFence[0] && marker.length >= definitionFence.length))
        ) {
            definitionFence = definitionFence ? '' : marker
            continue
        }
        if (definitionFence) continue
        const definition = /^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|([^\s]+))/.exec(line)
        if (definition && !references.has(refKey(definition[1]))) {
            references.set(refKey(definition[1]), definition[2] ?? definition[3])
        }
    }
    let fence = ''
    let resultLength = 0
    const result: string[] = []
    for (const line of lines) {
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
        if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
            fence = fence ? '' : marker
            result.push(line)
            continue
        }
        if (fence) {
            result.push(line)
            continue
        }
        const re =
            /(`+)([^`]*?)\1|!\[([^\]]*)\]\((?:<([^>\r\n]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)|!\[([^\]]*)\]\[([^\]]*)\]|<img\b[^>]*>|!\[/gi
        let last = 0
        let output = ''
        for (const match of line.matchAll(re)) {
            const index = match.index
            output += line.slice(last, index)
            const token = match[0]
            if (match[1]) output += token
            else if (token === '![') throw new Error('不支持的 Markdown 图片语法')
            else if (match[6] !== undefined) {
                const target = references.get(refKey(match[7] || match[6]))
                if (!target) throw new Error(`找不到图片引用：${match[7] || match[6]}`)
                output += `![${match[6]}](${await convert(target)})`
            } else if (token.startsWith('!')) {
                const title =
                    /\s+(?:"[^"]*"|'[^']*'|\([^)]*\))\)$/.exec(token)?.[0].slice(0, -1) ?? ''
                output += `![${match[3]}](${await convert(match[4] ?? match[5])}${title})`
            } else {
                const src = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(token)
                if (!src) throw new Error('图片标签缺少地址')
                const converted = await convert(src[2].replace(/&amp;/g, '&'))
                output +=
                    token.slice(0, src.index) +
                    src[0].replace(src[2], converted) +
                    token.slice(src.index + src[0].length)
            }
            if (resultLength + output.length > 40 * 1024 * 1024)
                throw new Error('分享内容超过大小上限')
            last = index + token.length
        }
        const renderedLine = output + line.slice(last)
        resultLength += renderedLine.length
        if (resultLength > 40 * 1024 * 1024) throw new Error('分享内容超过大小上限')
        result.push(renderedLine)
    }
    const shared = result.join('')
    if (shared.length > 40 * 1024 * 1024) throw new Error('分享内容超过大小上限')
    const root = getAppDataPath('分享临时文件')
    await mkdir(root, { recursive: true })
    await cleanOldShares(root)
    const dir = await mkdtemp(join(root, SHARE_PREFIX))
    const name = `${basename(path, extname(path))}.md`
    const copy = join(dir, name)
    let copyCreated = false
    let markerCreated = false
    try {
        await writeFile(copy, shared, { encoding: 'utf8', flag: 'wx' })
        copyCreated = true
        await writeFile(join(dir, SHARE_MARKER), JSON.stringify(name), { flag: 'wx' })
        markerCreated = true
        if (!(await writeFilesToClipboard([copy]))) throw new Error('写入文件剪贴板失败')
    } catch (error) {
        if (copyCreated) await rm(copy, { force: true }).catch(() => {})
        if (markerCreated) await rm(join(dir, SHARE_MARKER), { force: true }).catch(() => {})
        await rmdir(dir).catch(() => {})
        throw error
    }
}
