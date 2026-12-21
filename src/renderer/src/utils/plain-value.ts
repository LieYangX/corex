/**
 * 纯值转换工具
 *
 * Electron IPC 通过结构化克隆传递参数，Vue 的响应式代理（Proxy）无法被克隆，
 * 表单值在提交给主进程前必须剥离代理，否则会抛出 "An object could not be cloned"。
 */

/**
 * 递归转换为不含响应式代理的纯对象 / 数组
 *
 * @param value 任意值（可能来自 reactive / ref）
 * @returns 剥离代理后的等价纯值
 */
export function toPlainValue<T>(value: T): T {
    // 数组逐项转换，避免保留代理引用
    if (Array.isArray(value)) {
        return value.map((item) => toPlainValue(item)) as unknown as T
    }
    // 仅处理普通对象，其余对象（Date 等）原样返回
    if (
        value !== null &&
        typeof value === 'object' &&
        Object.getPrototypeOf(value) === Object.prototype
    ) {
        const result: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            result[key] = toPlainValue(item)
        }
        return result as T
    }
    return value
}
