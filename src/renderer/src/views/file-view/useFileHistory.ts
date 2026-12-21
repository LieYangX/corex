/**
 * 文件管理视图 - 操作撤销 / 重做历史
 *
 * 只保存操作闭包（undo / redo 副作用），由调用方构造具体逆操作：
 * 移动 / 重命名 / 新建 / 粘贴复制可撤销；删除为永久删除（确认弹窗已提示），不入历史。
 */

import { computed, ref } from 'vue'
import type { ComputedRef } from 'vue'

/** 历史条目（label 仅作调试 / 未来展示用） */
interface HistoryEntry {
    label: string
    undo: () => Promise<void>
    redo: () => Promise<void>
}

/** 文件操作撤销 / 重做历史接口 */
export interface FileHistoryApi {
    /** 是否有可撤销的操作 */
    canUndo: ComputedRef<boolean>
    /** 是否有可重做的操作 */
    canRedo: ComputedRef<boolean>
    /** 记录一个可撤销操作（undo / redo 均为异步副作用，由调用方构造） */
    record: (label: string, undo: () => Promise<void>, redo: () => Promise<void>) => void
    /** 撤销最近一次操作 */
    undo: () => Promise<void>
    /** 重做被撤销的操作 */
    redo: () => Promise<void>
    /** 清空历史（文件根目录变更等场景） */
    clear: () => void
}

/**
 * 操作撤销 / 重做历史
 *
 * @param limit 历史栈上限（超出丢弃最旧记录）
 */
export function useFileHistory(limit = 50): FileHistoryApi {
    /** 撤销栈（栈顶为最近操作） */
    const undoStack = ref<HistoryEntry[]>([])
    /** 重做栈（撤销后压入，新操作时清空） */
    const redoStack = ref<HistoryEntry[]>([])

    /** 是否有可撤销的操作 */
    const canUndo = computed(() => undoStack.value.length > 0)
    /** 是否有可重做的操作 */
    const canRedo = computed(() => redoStack.value.length > 0)

    /**
     * 记录一个可撤销操作
     *
     * @param label 操作描述（调试 / 展示用）
     * @param undo 撤销副作用
     * @param redo 重做副作用
     */
    function record(label: string, undo: () => Promise<void>, redo: () => Promise<void>): void {
        undoStack.value.push({ label, undo, redo })
        if (undoStack.value.length > limit) {
            undoStack.value.shift()
        }
        // 新操作使旧的重做路径失效
        redoStack.value = []
    }

    /**
     * 撤销最近一次操作（无操作时静默忽略）
     */
    async function undo(): Promise<void> {
        const entry = undoStack.value.pop()
        if (!entry) return
        await entry.undo()
        redoStack.value.push(entry)
    }

    /**
     * 重做被撤销的操作（无待重做操作时静默忽略）
     */
    async function redo(): Promise<void> {
        const entry = redoStack.value.pop()
        if (!entry) return
        await entry.redo()
        undoStack.value.push(entry)
    }

    /**
     * 清空全部历史
     */
    function clear(): void {
        undoStack.value = []
        redoStack.value = []
    }

    return { canUndo, canRedo, record, undo, redo, clear }
}
