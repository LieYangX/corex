import { describe, expect, it } from 'vitest'
import type { TaskDetail } from '../src/shared/types'
import { formatTaskBrief, latestTaskRemark } from '../src/renderer/src/utils/task-brief'

const detail = {
    task: {
        id: 7,
        title: '联调',
        flow_name: '开发',
        description: '验证接口',
        current_node_name: '验收'
    },
    events: [{ remark: '旧结论' }, { remark: ' 已验收 ' }, { remark: ' ' }],
    logs: [{ message: '未选中的内部日志' }],
    context: { hidden: '未选中的内部变量' }
} as TaskDetail

describe('任务上下文和交接正文', () => {
    it('只取最近的非空备注作为可编辑初值', () => {
        expect(latestTaskRemark(detail)).toBe('已验收')
        expect(latestTaskRemark({ ...detail, events: [] })).toBe('')
    })

    it('复制范围限定在任务信息、预览字段和选中的路径', () => {
        const input = { detail, conclusion: '通过', nextStep: '回访', files: ['/工作区/方案.md'] }
        const context = formatTaskBrief(input)
        expect(context).toContain('CoreX 任务 #7')
        expect(context).toContain('## 下一步\n回访')
        expect(context).toContain('## 文件引用\n- /工作区/方案.md')
        expect(context).not.toContain('未选中')
        expect(formatTaskBrief({ ...input, files: [] })).not.toContain('## 文件引用')
        expect(formatTaskBrief(input, true)).toContain('## 待跟进事项\n回访')
    })
})
