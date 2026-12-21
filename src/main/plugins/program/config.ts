/**
 * 插件程序设置能力（ProgramConfigApi）
 *
 * 读取全部程序设置（深拷贝快照）；写入仅限白名单简单键，
 * 复杂设置（文件根目录 / 版本控制 / 知识库）走业务接口（api.call）或由程序维护。
 */

import type { AppSettings } from '@shared/types'
import type { ProgramConfigApi } from './types'

/** 可写设置键白名单：key → 中文标签（仅限布尔 / 数字简单键） */
const WRITABLE_KEYS = {
    autoSave: '自动保存',
    editorFontSize: '编辑器字体大小',
    showHiddenFiles: '显示隐藏文件',
    kbAutoMaintain: '知识库自动维护'
} as const

/** 可写设置键 */
type WritableKey = keyof typeof WRITABLE_KEYS

/** 设置服务依赖（懒加载注入，避免模块加载期访问 electron） */
export interface ConfigApiDeps {
    /** 读取全部设置 */
    getSettings: () => AppSettings
    /** 写入简单设置（白名单键，值类型由实现断言） */
    setSetting?: (key: WritableKey, value: unknown) => void
    /** 文件管理根目录 */
    getFileRoot: () => string
}

/**
 * 创建程序设置能力
 *
 * @param deps 设置服务依赖
 * @returns 程序设置能力
 */
export function createConfigApi(deps: ConfigApiDeps): ProgramConfigApi {
    return {
        // 返回深拷贝快照，防止插件直接改动程序内部设置对象
        get: () => JSON.parse(JSON.stringify(deps.getSettings())) as unknown,
        getKey: (key) => {
            const settings = deps.getSettings() as unknown as Record<string, unknown>
            return key in settings ? settings[key] : undefined
        },
        set: (key, value) => {
            if (!(key in WRITABLE_KEYS)) {
                throw new Error(
                    `设置键「${key}」不在可写白名单内（仅支持：${Object.keys(WRITABLE_KEYS).join(' / ')}）`
                )
            }
            if (!deps.setSetting) {
                throw new Error('当前环境不支持写入程序设置')
            }
            // 类型断言：布尔键必须为 boolean，数字键必须为有限数字
            const typedKey = key as WritableKey
            if (typedKey === 'editorFontSize') {
                if (typeof value !== 'number' || !Number.isFinite(value)) {
                    throw new Error('editorFontSize 必须是数字')
                }
            } else if (typeof value !== 'boolean') {
                throw new Error(`${WRITABLE_KEYS[typedKey]}必须是布尔值`)
            }
            deps.setSetting(typedKey, value)
        },
        getFileRoot: () => deps.getFileRoot()
    }
}
