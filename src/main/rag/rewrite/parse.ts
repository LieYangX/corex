/**
 * RAG 查询改写：生成输出解析器（独立文件，worker 与单测共用）
 *
 * flan-t5 可能输出带编号（"1. xxx"）或重复内容，统一清洗：
 * 去编号前缀 / 去重 / 截断，输出 1~3 条干净改写候选。
 */

/** 生成的改写候选上限 */
const MAX_OUTPUTS = 3

/**
 * 解析模型生成输出：去编号 / 去重 / 截断
 *
 * @param result 生成结果（[{ generated_text }]）
 * @returns 清洗后的改写候选（至多 MAX_OUTPUTS 条，空输出返回空数组）
 */
export function parseOutputs(result: Array<{ generated_text: string }>): string[] {
    const candidates: string[] = []
    for (const item of result) {
        const text = item.generated_text.trim()
        if (!text) {
            continue
        }
        // 去编号前缀（1. / 1、 / 1) / 1． / - 等）
        const cleaned = text.replace(/^(\d+[.、)．]\s*|[-–—]\s*)/, '').trim()
        if (cleaned) {
            candidates.push(cleaned)
        }
    }
    // 去重并截断
    return [...new Set(candidates)].slice(0, MAX_OUTPUTS)
}
