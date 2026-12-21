/**
 * 页面快照构建（纯函数，可单测）
 *
 * browser_observe 消费「编号元素表 + 可见文本摘要」，
 * 全部裁剪逻辑集中在这里：元素紧凑渲染、文本首尾截取。
 */

/** 页面收集到的原始交互元素（由 browser.service 注入 data-corex-ref 后回传） */
export interface SnapshotElement {
    /** 元素编号（e1、e2…，与页面 data-corex-ref 属性对应） */
    ref: string
    /** 语义角色（button / link / textbox / select / checkbox…） */
    role: string
    /** 可读名称（aria-label / placeholder / 文本 / name） */
    name: string
    /** 当前值（输入框等；复选 / 单选框为 checked / unchecked） */
    value?: string
    /** 占位提示 */
    placeholder?: string
    /** 是否禁用 */
    disabled?: boolean
    /** 是否勾选（checkbox / radio；其余角色不采集） */
    checked?: boolean
    /** 链接地址（截断展示） */
    href?: string
}

/** 页面快照（browser_observe 返回） */
export interface PageSnapshot {
    /** 当前地址 */
    url: string
    /** 页面标题 */
    title: string
    /** 可见文本（已按预算截取） */
    text: string
    /** 交互元素（最多 SNAPSHOT_ELEMENT_LIMIT 个） */
    elements: SnapshotElement[]
    /** 是否发生截断（元素或文本） */
    truncated: boolean
}

/** 元素列表上限（防快照爆炸） */
export const SNAPSHOT_ELEMENT_LIMIT = 200

/** 可见文本上限（字符） */
export const SNAPSHOT_TEXT_LIMIT = 4000

/**
 * 元素紧凑渲染：每行 `e1|button|登录`
 *
 * @param elements 元素表
 * @param limit 行数上限
 * @returns 紧凑文本（供 browser_observe 结果渲染）
 */
export function compactElements(
    elements: SnapshotElement[],
    limit = SNAPSHOT_ELEMENT_LIMIT
): string {
    return elements
        .slice(0, limit)
        .map((el) => {
            const extras: string[] = []
            if (el.value) {
                extras.push(`值:${el.value}`)
            }
            if (el.placeholder) {
                extras.push(`提示:${el.placeholder}`)
            }
            if (el.disabled) {
                extras.push('禁用')
            }
            const tail = extras.length ? `|${extras.join(',')}` : ''
            return `${el.ref}|${el.role}|${el.name}${tail}`
        })
        .join('\n')
}

/**
 * 文本首尾截取（保留头部与尾部，中间省略）
 *
 * @param text 原始文本
 * @param maxChars 字符上限
 * @returns 截取后的文本
 */
export function summarizeText(text: string, maxChars = SNAPSHOT_TEXT_LIMIT): string {
    const normalized = text.replace(/\s+\n/g, '\n').trim()
    if (normalized.length <= maxChars) {
        return normalized
    }
    const head = Math.floor(maxChars * 0.7)
    const tail = maxChars - head
    const omitted = normalized.length - maxChars
    return `${normalized.slice(0, head)}\n…（已省略 ${omitted} 字符）…\n${normalized.slice(-tail)}`
}
