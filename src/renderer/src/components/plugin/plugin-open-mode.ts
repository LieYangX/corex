/**
 * 插件打开方式（全局单例状态）
 *
 * 普通打开优先采用该插件记住的方式，未记住时直接打开页签；
 * 主动选择打开方式时由 PluginOpenModeHost 展示弹窗。
 * @author xiangwei
 */
import { ref } from 'vue'
import { desktopApi } from '../../api'
import { callApi } from '../../utils/api-call'

/** 打开方式结果 */
export type PluginOpenMode = 'tab' | 'window' | 'cancel'

/** 打开入口可指定一次性方式，choose 表示主动询问 */
export type PluginOpenAction = 'tab' | 'window' | 'choose'

/** 持久化键前缀，按插件隔离偏好 */
const STORAGE_PREFIX = 'corex-plugin-open-mode:'

/** 待确认的打开请求 */
export interface PluginOpenModeRequest {
    /** 插件 key（偏好按插件保存） */
    pluginKey: string
    /** 插件名（弹窗展示） */
    pluginName: string
    /** 该插件是否已在工作区页签中打开 */
    tabOpened: boolean
}

/** 当前待确认请求（null 表示没有弹窗） */
export const pluginOpenModeRequest = ref<PluginOpenModeRequest | null>(null)

/** 等待用户选择的兑现函数（同一时刻只允许一个弹窗） */
let pendingResolve: ((mode: PluginOpenMode) => void) | null = null

/**
 * 读取该插件记住的方式，缺失、损坏或存储不可用时返回 null
 *
 * @param key 插件 key
 * @returns 记住的打开方式
 * @author xiangwei
 */
export function getRememberedPluginOpenMode(key: string): 'tab' | 'window' | null {
    try {
        const mode = localStorage.getItem(`${STORAGE_PREFIX}${key}`)
        return mode === 'tab' || mode === 'window' ? mode : null
    } catch {
        return null
    }
}

/**
 * 询问插件打开方式
 *
 * @param request 插件名与页签状态
 * @returns 用户选择（弹窗被关闭时视为取消）
 * @author xiangwei
 */
export function askPluginOpenMode(request: PluginOpenModeRequest): Promise<PluginOpenMode> {
    // 已有弹窗未处理：先按取消兑现，避免调用方永远挂起
    pendingResolve?.('cancel')
    pluginOpenModeRequest.value = request
    return new Promise<PluginOpenMode>((resolve) => {
        pendingResolve = resolve
    })
}

/**
 * 回传用户选择，确认时按勾选状态保存或清除该插件偏好
 *
 * @param mode 打开方式
 * @param remember 是否记住本次选择
 * @author xiangwei
 */
export function answerPluginOpenMode(mode: PluginOpenMode, remember = false): void {
    const request = pluginOpenModeRequest.value
    if (request && mode !== 'cancel') {
        try {
            const storageKey = `${STORAGE_PREFIX}${request.pluginKey}`
            if (remember) {
                localStorage.setItem(storageKey, mode)
            } else {
                localStorage.removeItem(storageKey)
            }
        } catch {
            // 存储不可用时仍执行本次选择，下次按默认页签打开
        }
    }
    pluginOpenModeRequest.value = null
    const resolve = pendingResolve
    pendingResolve = null
    resolve?.(mode)
}

/**
 * 按插件偏好或明确指定的方式打开，未记住偏好时默认页签
 *
 * @param params 插件信息、页签动作与可选的一次性打开方式
 * @author xiangwei
 */
export async function openPluginWithMode(params: {
    /** 插件 key */
    key: string
    /** 插件名（弹窗展示） */
    name: string
    /** 该插件是否已在工作区页签中打开 */
    tabOpened: boolean
    /** 页签方式的打开动作 */
    openInTab: () => void
    /** 主动指定方式；省略时读取偏好 */
    mode?: PluginOpenAction
}): Promise<void> {
    const mode =
        params.mode === 'choose'
            ? await askPluginOpenMode({
                  pluginKey: params.key,
                  pluginName: params.name,
                  tabOpened: params.tabOpened
              })
            : (params.mode ?? getRememberedPluginOpenMode(params.key) ?? 'tab')
    if (mode === 'tab') {
        params.openInTab()
        return
    }
    if (mode === 'window') {
        await callApi(() => desktopApi.plugin.openWindow(params.key), '打开插件窗口失败')
    }
}
