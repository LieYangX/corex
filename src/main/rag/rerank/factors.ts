/**
 * RAG 三因子重排：时间 / 点击因子（纯函数）
 *
 * 时间因子 β：Time_Score = floor + (1-floor) × 0.5 ^ (age_days / halfLifeDays)，
 * 时间源用文件修改时间（内容新鲜度，不用索引时间）；默认半衰期 30 天。
 * v3.0 新增封底 floor（D14 修复）：旧文件保留基础竞争力，抑制「一改文件整个文件
 * 变新、旧内容搭便车」的副作用。
 * 点击因子 γ：Click_Score = min(1 - 1/(decay_count+1), clickCap)，decay_count 为
 * 半衰衰减反馈计数（D15 修复，来自 kb_feedback 表），平滑公式抑制马太效应，
 * 封顶 0.80 防单篇文档长期垄断；负反馈（skip）可把分压到 0。
 */

/**
 * 计算时间因子分（半衰期衰减 + 封底）
 *
 * @param mtimeIso 文件修改时间（ISO 字符串，kb_files.mtime）
 * @param now 当前时间戳（测试可注入）
 * @param halfLifeDays 半衰期（天）
 * @param floor 时间因子封底（默认 0.25，旧文件保留基础竞争力）
 * @returns 时间因子分（floor~1，越新越接近 1）
 */
export function timeScore(
    mtimeIso: string,
    now: number,
    halfLifeDays: number,
    floor = 0.25
): number {
    const mtime = Date.parse(mtimeIso)
    if (!Number.isFinite(mtime) || mtime <= 0) {
        // mtime 缺失 / 非法：中性分（不偏袒也不惩罚）
        return 0.5
    }
    const ageDays = Math.max(0, (now - mtime) / 86400000)
    return floor + (1 - floor) * Math.pow(0.5, ageDays / halfLifeDays)
}

/**
 * 计算点击因子分（半衰衰减计数平滑归一化 + 封顶）
 *
 * @param decayCount 半衰衰减反馈计数（可为负：负反馈压低分数）
 * @param clickCap 封顶值（默认 0.80）
 * @returns 点击因子分（0~1）
 */
export function clickScore(decayCount: number, clickCap: number): number {
    const count = Math.max(0, decayCount)
    return Math.min(1 - 1 / (count + 1), clickCap)
}
