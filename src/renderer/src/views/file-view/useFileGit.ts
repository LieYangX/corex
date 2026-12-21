/**
 * 文件管理视图 - 版本控制与自动保存设置逻辑
 * git 状态 / 提交 / 历史 / 回退，以及自动保存开关（随设置读取）。
 */
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { GitStatus, GitVersion } from '@shared/types'
import { callApi } from '../../utils/api-call'
import { desktopApi } from '../../api'
import { showToast } from '../../components/toast'
import type { FileBrowserApi } from './useFileBrowser'
import type { FileTabsApi } from './useFileTabs'

/** 文件管理视图版本控制与自动保存设置逻辑接口 */
export interface FileGitApi {
    vcEnabled: Ref<boolean>
    autoSaveEnabled: Ref<boolean>
    wrapFileTabs: Ref<boolean>
    vcStatus: Ref<GitStatus | null>
    commitOpen: Ref<boolean>
    commitMessage: Ref<string>
    committing: Ref<boolean>
    historyOpen: Ref<boolean>
    versions: Ref<GitVersion[]>
    versionsLoading: Ref<boolean>
    rollbackTarget: Ref<GitVersion | null>
    rollingBack: Ref<boolean>
    changeCount: ComputedRef<number>
    changePath: (line: string) => string
    formatDateTime: (iso: string) => string
    loadVcStatus: (isCurrent?: () => boolean) => Promise<void>
    refreshVcStatus: () => Promise<void>
    openCommit: () => Promise<void>
    closeCommit: () => void
    submitCommit: () => Promise<void>
    openHistory: () => Promise<void>
    doRollback: () => Promise<void>
}

/**
 * 文件管理视图版本控制与自动保存设置逻辑
 *
 * @param browser 目录树与布局逻辑
 * @param tabs 多标签编辑逻辑
 */
export function useFileGit(browser: FileBrowserApi, tabs: FileTabsApi): FileGitApi {
    /** 版本控制是否开启（决定页头提交 / 历史按钮显隐） */
    const vcEnabled = ref(false)
    /** 是否自动保存文件（开启后隐藏保存按钮，并定时 / 失焦自动保存） */
    const autoSaveEnabled = ref(false)
    const wrapFileTabs = ref(true)
    /** git 状态（提交弹窗展示待提交更改） */
    const vcStatus = ref<GitStatus | null>(null)
    /** 提交弹窗开关 */
    const commitOpen = ref(false)
    /** 提交说明 */
    const commitMessage = ref('')
    /** 提交执行中标记 */
    const committing = ref(false)
    /** 版本历史弹窗开关 */
    const historyOpen = ref(false)
    /** 版本历史列表（新 → 旧） */
    const versions = ref<GitVersion[]>([])
    /** 版本历史加载中标记 */
    const versionsLoading = ref(false)
    /** 回退目标版本（非空时展示确认弹窗） */
    const rollbackTarget = ref<GitVersion | null>(null)
    /** 回退执行中标记 */
    const rollingBack = ref(false)

    /** 待提交更改数量（提交弹窗禁用逻辑用） */
    const changeCount = computed(() => vcStatus.value?.changes.length ?? 0)

    /**
     * 从 porcelain 行提取变更路径（前两位状态码后的部分）
     *
     * @param line git status --porcelain 输出行
     * @returns 路径（重命名形如 "old -> new"）
     */
    function changePath(line: string): string {
        return line.slice(3)
    }

    /**
     * 格式化版本时间（本地时区，YYYY-MM-DD HH:mm）
     *
     * @param iso ISO 时间字符串
     * @returns 格式化后的时间
     */
    function formatDateTime(iso: string): string {
        const date = new Date(iso)
        const pad = (n: number): string => String(n).padStart(2, '0')
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
            date.getHours()
        )}:${pad(date.getMinutes())}`
    }

    /**
     * 加载当前激活周期的设置，旧请求不得改写新周期的自动保存状态。
     *
     * @param isCurrent 当前请求是否仍属于前台页面
     * @author xiangwei
     */
    async function loadVcStatus(isCurrent: () => boolean = () => true): Promise<void> {
        const settings = await callApi(() => desktopApi.settings.get(), '读取设置失败')
        if (!isCurrent()) return
        vcEnabled.value = settings?.versionControl === true
        autoSaveEnabled.value = settings?.autoSave === true
        if (settings) wrapFileTabs.value = settings.wrapFileTabs !== false
        if (!vcEnabled.value) {
            vcStatus.value = null
            return
        }
        await refreshVcStatus()
    }

    /**
     * 刷新 git 状态（仅在版本控制开启时拉取）
     */
    async function refreshVcStatus(): Promise<void> {
        if (!vcEnabled.value) return
        const status = await callApi(() => desktopApi.git.status(), '读取版本状态失败')
        vcStatus.value = status ?? null
    }

    /**
     * 打开提交弹窗并刷新待提交更改
     */
    async function openCommit(): Promise<void> {
        commitOpen.value = true
        commitMessage.value = ''
        await refreshVcStatus()
    }

    /**
     * 关闭提交弹窗（未提交时直接关闭）
     */
    function closeCommit(): void {
        commitOpen.value = false
    }

    /**
     * 提交全部更改
     */
    async function submitCommit(): Promise<void> {
        const message = commitMessage.value.trim()
        if (!message || changeCount.value === 0) return
        committing.value = true
        const status = await callApi(() => desktopApi.git.commit(message), '提交失败')
        committing.value = false
        if (!status) return
        vcStatus.value = status
        commitOpen.value = false
        showToast(`版本已提交：${message}`, 'success')
        await browser.refreshTree()
    }

    /**
     * 打开版本历史弹窗并加载版本列表
     */
    async function openHistory(): Promise<void> {
        historyOpen.value = true
        versionsLoading.value = true
        const list = await callApi(() => desktopApi.git.log(), '读取版本历史失败')
        versionsLoading.value = false
        versions.value = list ?? []
    }

    /**
     * 执行回退：git reset --hard 到目标版本，随后刷新目录树并重载已打开标签
     */
    async function doRollback(): Promise<void> {
        const target = rollbackTarget.value
        if (!target) return
        rollingBack.value = true
        const status = await callApi(() => desktopApi.git.rollback(target.hash), '回退失败')
        rollingBack.value = false
        rollbackTarget.value = null
        if (!status) return
        vcStatus.value = status
        showToast(`已回退到版本 ${target.shortHash}`, 'success')
        await browser.refreshTree()
        await tabs.reloadOpenTabs()
        // 回退后磁盘 HEAD 已变化，重新拉取版本列表，让历史弹窗数据同步刷新
        versionsLoading.value = true
        const list = await callApi(() => desktopApi.git.log(), '读取版本历史失败')
        versionsLoading.value = false
        versions.value = list ?? []
    }

    return {
        vcEnabled,
        autoSaveEnabled,
        wrapFileTabs,
        vcStatus,
        commitOpen,
        commitMessage,
        committing,
        historyOpen,
        versions,
        versionsLoading,
        rollbackTarget,
        rollingBack,
        changeCount,
        changePath,
        formatDateTime,
        loadVcStatus,
        refreshVcStatus,
        openCommit,
        closeCommit,
        submitCommit,
        openHistory,
        doRollback
    }
}
