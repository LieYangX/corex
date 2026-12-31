import type { TaskDetail } from '@shared/types'

interface TaskBriefInput {
    detail: TaskDetail
    conclusion: string
    nextStep: string
    files: string[]
}

/** 以最近一次有备注的推进或回退作为起点，不推断任务结论。 */
export function latestTaskRemark(detail: TaskDetail): string {
    return detail.events.findLast((event) => event.remark.trim())?.remark.trim() ?? ''
}

/** 生成可预览和复制的正文；不读取文件内容、日志或流程运行参数。 */
export function formatTaskBrief(input: TaskBriefInput): string {
    const { detail, conclusion, nextStep, files } = input
    const { task } = detail
    const title = task.title.replace(/\s+/g, ' ').trim()
    return [
        `# 任务上下文：${title}`,
        `来源：CoreX 任务 #${task.id} · ${task.flow_name}`,
        task.current_node_name ? `当前节点：${task.current_node_name}` : '',
        task.description?.trim() ? `## 任务目标\n${task.description.trim()}` : '',
        conclusion.trim() ? `## 已有结论\n${conclusion.trim()}` : '',
        nextStep.trim() ? `## 下一步\n${nextStep.trim()}` : '',
        files.length ? `## 文件引用\n${files.map((path) => `- ${path}`).join('\n')}` : ''
    ]
        .filter(Boolean)
        .join('\n\n')
}
