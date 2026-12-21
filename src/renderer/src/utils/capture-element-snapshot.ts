/**
 * 将浮层 DOM 捕获为带有内联计算样式的 PNG 纹理，供 Genie WebGL 网格复用。
 * 独立 SVG 文档无法读取应用样式表与 CSS 变量，因此必须逐节点内联已解析样式。
 */

const SNAPSHOT_SKIP_PREFIXES = [
    '-webkit-',
    'view-transition',
    'anchor-',
    'scroll-timeline',
    'timeline-',
    'position-try',
    'rail-',
    'reading-',
    'interpolate-',
    'dynamic-range',
    'baseline-',
    'caret-',
    'field-sizing',
    'frame-sizing',
    'text-fit',
    'trigger-scope',
    'rule-',
    'corner-'
]

const SNAPSHOT_SKIP_PROPS = new Set([
    'cursor',
    'pointer-events',
    'transform',
    'will-change',
    'transition',
    'animation',
    'content',
    'quotes'
])

function shouldSkipSnapshotProp(prop: string): boolean {
    if (prop.startsWith('--') || SNAPSHOT_SKIP_PROPS.has(prop)) return true
    return SNAPSHOT_SKIP_PREFIXES.some((prefix) => prop.startsWith(prefix))
}

function inlineComputedStyles(source: Element, target: Element): void {
    if (source instanceof HTMLElement && target instanceof HTMLElement) {
        const computed = getComputedStyle(source)
        const parts: string[] = []
        for (const prop of computed) {
            if (shouldSkipSnapshotProp(prop)) continue
            const value = computed.getPropertyValue(prop)
            if (value) parts.push(`${prop}:${value}`)
        }
        target.setAttribute('style', parts.join(';'))
        target.style.setProperty('visibility', 'visible', 'important')
        target.style.setProperty('opacity', '1', 'important')
        target.style.setProperty('scrollbar-width', 'none', 'important')
    }
    const children = Array.from(source.children)
    const targets = Array.from(target.children)
    for (let i = 0; i < children.length; i += 1) {
        inlineComputedStyles(children[i], targets[i])
    }
}

/** 移除 XML 1.0 不允许的字符，避免 SVG 因属性控制字符无法解码。 */
export function sanitizeXmlChars(text: string): string {
    return text.replace(
        // eslint-disable-next-line no-control-regex -- 过滤 XML 1.0 禁止字符
        /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
        ''
    )
}

function describeSvgParseError(svg: string): string {
    try {
        const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
        const error = parsed.querySelector('parsererror')
        if (!error) return ''
        return (error.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200)
    } catch (error) {
        return `DOMParser 异常：${String(error).slice(0, 120)}`
    }
}

/**
 * @param element 要捕获的浮层内容
 * @returns 含真实主题与子元素样式的 canvas
 * @author xiangwei
 */
export async function captureElementSnapshot(element: HTMLElement): Promise<HTMLCanvasElement> {
    const rect = element.getBoundingClientRect()
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const width = Math.max(1, Math.round(rect.width * dpr))
    const height = Math.max(1, Math.round(rect.height * dpr))
    const computed = getComputedStyle(element)

    const clone = element.cloneNode(true) as HTMLElement
    inlineComputedStyles(element, clone)
    clone.style.setProperty('position', 'relative', 'important')
    clone.style.setProperty('left', '0', 'important')
    clone.style.setProperty('top', '0', 'important')
    clone.style.setProperty('box-sizing', 'border-box', 'important')
    clone.style.setProperty('width', `${rect.width}px`, 'important')
    clone.style.setProperty('height', `${rect.height}px`, 'important')
    clone.style.setProperty('margin', '0', 'important')
    const style = document.createElement('style')
    style.textContent = '*::-webkit-scrollbar { display: none !important; }'
    clone.prepend(style)
    clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
    const serialized = sanitizeXmlChars(new XMLSerializer().serializeToString(clone))
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<foreignObject width="100%" height="100%" transform="scale(${dpr})">` +
        `${serialized}</foreignObject></svg>`
    const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(
            () => reject(new Error(`浮层快照超时（SVG ${svg.length} 字符）`)),
            3000
        )
        image.onload = () => {
            window.clearTimeout(timer)
            resolve()
        }
        image.onerror = () => {
            window.clearTimeout(timer)
            const parseError = describeSvgParseError(svg)
            reject(
                new Error(
                    `浮层快照失败（SVG ${svg.length} 字符，data URI ${dataUri.length} 字符` +
                        `${parseError ? `，解析错误：${parseError}` : '，XML 本身可解析'}）`
                )
            )
        }
        image.src = dataUri
    })

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浮层快照画布不可用')
    const radius = parseFloat(computed.borderTopLeftRadius) * dpr
    const effectiveRadius = Math.min(Number.isFinite(radius) ? radius : 0, width / 2, height / 2)
    context.beginPath()
    context.roundRect(0, 0, width, height, effectiveRadius)
    context.save()
    context.clip()
    context.fillStyle = computed.backgroundColor || '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0)
    context.restore()
    return canvas
}
