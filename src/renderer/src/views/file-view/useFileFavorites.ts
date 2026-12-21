import { ref, type Ref } from 'vue'
import { showToast } from '../../components/toast'
import { remapPath } from '../../utils/file-util'

const STORAGE_KEY = 'corex:file-favorites'

/** 保存本机收藏；使用绝对路径，不依赖当前文件树或任务工作区。 @author xiangwei */
export function useFileFavorites(): {
    paths: Ref<string[]>
    toggle: (path: string) => void
    remap: (from: string, to: string) => void
} {
    const paths = ref(loadPaths())

    /** 写入成功后更新列表，避免提示已收藏却无法持久化。 */
    function save(next: string[]): void {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
            paths.value = next
        } catch {
            showToast('保存收藏失败', 'error')
        }
    }

    /** 切换文件的收藏状态。 */
    function toggle(path: string): void {
        const next = paths.value.includes(path)
            ? paths.value.filter((item) => item !== path)
            : [...paths.value, path]
        save(next)
    }

    /** 文件或上级目录改名、移动时，同步收藏路径。 */
    function remap(from: string, to: string): void {
        const next = paths.value.map((path) => remapPath(path, from, to))
        if (next.some((path, index) => path !== paths.value[index])) {
            save([...new Set(next)])
        }
    }

    return { paths, toggle, remap }
}

/** 忽略损坏的收藏记录，确保能继续打开文件页面。 */
function loadPaths(): string[] {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
        if (Array.isArray(stored)) {
            const paths = stored.filter(
                (path): path is string => typeof path === 'string' && !!path.trim()
            )
            return [...new Set(paths)]
        }
    } catch {
        return []
    }
    return []
}
