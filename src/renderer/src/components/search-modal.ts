/**
 * 全局文件搜索弹窗状态
 * FileSearchModal 在 App 级渲染，任意页签均可打开；
 * 打开时不切换页面，点击结果后再跳转工作台定位并打开文件。
 */
import { ref, shallowRef } from 'vue'

/** 全局文件搜索弹窗开关 */
export const fileSearchOpen = ref(false)

/** 已打开标签的显示信息，供全局搜索切换；不暴露编辑内容。 */
export const searchableWorkspaceTabs = shallowRef<Array<{ path: string; name: string }>>([])

/**
 * 打开全局文件搜索弹窗
 */
export function openFileSearch(): void {
    fileSearchOpen.value = true
}

/**
 * 关闭全局文件搜索弹窗
 */
export function closeFileSearch(): void {
    fileSearchOpen.value = false
}
