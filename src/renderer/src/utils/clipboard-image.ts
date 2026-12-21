import { desktopApi } from '../api'

/** 找到剪贴板中的首张图片，普通文本粘贴保持原样。 */
export function clipboardImage(event: ClipboardEvent): File | null {
    return (
        Array.from(event.clipboardData?.items ?? [])
            .find((item) => item.kind === 'file' && item.type.startsWith('image/'))
            ?.getAsFile() ?? null
    )
}

/** 保存图片并返回 Markdown 地址。 */
export async function savePastedImage(path: string, image: File): Promise<string> {
    if (image.size > 8 * 1024 * 1024) throw new Error('图片超过 8MB')
    const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('读取剪贴板图片失败'))
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.readAsDataURL(image)
    })
    return desktopApi.file.saveImage(path, image.type, data)
}

/** 构造可处理空格和括号的标准 Markdown 图片语法。 */
export function markdownImage(path: string): string {
    return `![图片](<${path.replace(/</g, '%3C').replace(/>/g, '%3E')}>)`
}
