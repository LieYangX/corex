import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { getImagesDir } from '../utils/app-data-path'
import { readTextFile } from './file.service'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/** 校验剪贴板图片内容，仅接受受预览协议支持的光栅格式。 */
export function decodeClipboardImage(mime: string, base64: string): { bytes: Buffer; ext: string } {
    if (
        !base64 ||
        base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
    ) {
        throw new Error('图片数据无效或超过 8MB')
    }
    const bytes = Buffer.from(base64, 'base64')
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== base64)
        throw new Error('图片数据无效或超过 8MB')
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    const gif = ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))
    const webp =
        bytes.length >= 12 &&
        bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
        bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    const ext =
        mime === 'image/png' && png
            ? 'png'
            : mime === 'image/jpeg' && jpeg
              ? 'jpg'
              : mime === 'image/gif' && gif
                ? 'gif'
                : mime === 'image/webp' && webp
                  ? 'webp'
                  : ''
    if (!ext) throw new Error('不支持的图片格式或图片内容无效')
    return { bytes, ext }
}

/** 保存用户粘贴图片，文件名独立于转换图片清理范围。 */
export async function saveClipboardImage(
    path: string,
    mime: string,
    base64: string
): Promise<string> {
    if (!['.md', '.markdown'].includes(extname(path).toLowerCase()))
        throw new Error('仅 Markdown 文件支持粘贴图片')
    await readTextFile(path)
    const { bytes, ext } = decodeClipboardImage(mime, base64)
    const target = join(getImagesDir(), `paste_${randomUUID()}.${ext}`)
    await writeFile(target, bytes, { flag: 'wx' })
    return target.replace(/\\/g, '/')
}
