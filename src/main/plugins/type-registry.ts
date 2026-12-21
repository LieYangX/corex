/**
 * 插件类型注册表
 *
 * 插件类型从硬编码字面量变为可动态注册：每种类型 = 统一的开发流程
 * （manifest + 入口函数 + 入参模式 + 展示契约）+ 各自的调用时机（宿主适配器）。
 * 后续新增类型只需 registerPluginType + 实现对应宿主，插件开发流程保持一致。
 */

import type { PluginTypeDef } from '@shared/types'
import type { FlowPlugin } from './types'

/**
 * 插件类型注册表
 */
export class PluginTypeRegistry {
    private readonly types = new Map<string, PluginTypeDef>()

    /**
     * 注册插件类型
     *
     * @param def 类型定义
     * @throws 类型重复注册时抛出异常
     */
    register(def: PluginTypeDef): void {
        if (this.types.has(def.id)) {
            throw new Error(`插件类型重复注册：${def.id}`)
        }
        if (!def.entryFn) {
            throw new Error(`插件类型 ${def.id} 缺少入口函数声明（entryFn）`)
        }
        this.types.set(def.id, def)
    }

    /**
     * 查询类型定义
     *
     * @param id 类型标识
     * @returns 类型定义（未注册返回 undefined）
     */
    get(id: string): PluginTypeDef | undefined {
        return this.types.get(id)
    }

    /**
     * 查询类型定义，未注册时抛错
     *
     * @param id 类型标识
     * @returns 类型定义
     * @throws 类型未注册时抛出异常
     */
    require(id: string): PluginTypeDef {
        const def = this.types.get(id)
        if (!def) {
            throw new Error(`插件类型未注册：${id}`)
        }
        return def
    }

    /**
     * 查询类型是否已注册
     *
     * @param id 类型标识
     * @returns 是否注册
     */
    has(id: string): boolean {
        return this.types.has(id)
    }

    /**
     * 列出全部已注册类型（按 order 排序）
     *
     * @returns 类型定义列表
     */
    list(): PluginTypeDef[] {
        return [...this.types.values()].sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
    }

    /**
     * 校验插件的入口函数与类型契约一致
     *
     * @param plugin 插件定义
     * @returns 错误信息（校验通过返回 null）
     */
    validateEntryFn(plugin: FlowPlugin): string | null {
        const id = plugin.type ?? 'flow'
        const def = this.types.get(id)
        if (!def) {
            return `插件类型未注册：${id}`
        }
        const fn = (plugin as unknown as Record<string, unknown>)[def.entryFn]
        if (typeof fn !== 'function') {
            return `${def.label}缺少 ${def.entryFn} 函数`
        }
        return null
    }
}

/** 全局插件类型注册表单例 */
export const pluginTypeRegistry = new PluginTypeRegistry()

/**
 * 注册内置插件类型（flow / embed）
 *
 * 启动时先于插件注册调用，保证 validateRegistration 可校验动态类型。
 */
export function registerBuiltinPluginTypes(): void {
    // 幂等注册：重复调用跳过已注册类型（测试顶层预注册 + 启动 initPluginSystem 可共存）
    const defs: PluginTypeDef[] = [
        {
            id: 'flow',
            label: '流程插件',
            category: 'flow-event',
            description: '绑定流程节点事件，随流程推进执行',
            entryFn: 'handle',
            paramsMode: 'event-binding',
            presentKinds: ['json', 'text'],
            order: 1,
            isEventDriven: true
        },
        {
            id: 'embed',
            label: '内嵌插件',
            category: 'embedded',
            description: '自带操作页面（可含后台服务），页面动作经 invoke 执行',
            entryFn: 'invoke',
            paramsMode: 'config-only',
            presentKinds: ['table', 'kv', 'list', 'json', 'text'],
            order: 2,
            isEventDriven: true
        }
    ]
    for (const def of defs) {
        if (!pluginTypeRegistry.get(def.id)) {
            pluginTypeRegistry.register(def)
        }
    }
}
