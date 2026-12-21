/**
 * RAG 缓存公共工具：简单字符串哈希（FNV-1a 32 位）
 *
 * 缓存键 / 参数指纹用，不追求密码学强度；跨文件共用避免重复实现。
 */

/**
 * 计算字符串哈希
 *
 * @param text 输入文本
 * @returns 十六进制哈希
 */
export function hashString(text: string): string {
    let hash = 0x811c9dc5
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(16)
}
