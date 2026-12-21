/**
 * 绑定参数模板解析
 *
 * 支持 {{ input.x }} / {{ context.y }} / {{ node.name }} / {{ flow.name }} / {{ run.id }} /
 * {{ now.date }}（当前日期 YYYY-MM-DD）/ {{ now.datetime }}（当前日期时间 YYYY-MM-DD HH:mm:ss），
 * 无法解析的占位符保持原样（不抛错），可嵌套于对象与数组。
 */

import type { RunContext } from './run-context'

/** 模板解析作用域 */
export interface TemplateScope {
    /** 启动入参 */
    input: Record<string, unknown>
    /** 运行数据袋 */
    context: RunContext
    /** 当前节点 */
    node: { key: string; name: string; type: string }
    /** 流程与版本信息 */
    flow: { id: number; name: string; versionNo: number }
}

/** 模板占位符正则：{{ path }} */
const PLACEHOLDER_PATTERN = /\{\{\s*([\w.]+)\s*\}\}/g

/**
 * 递归解析对象中的模板占位符
 *
 * @param value 待解析值
 * @param scope 解析作用域
 * @returns 解析后的值
 */
export function resolveTemplates(value: unknown, scope: TemplateScope): unknown {
    if (typeof value === 'string') {
        return value.replace(PLACEHOLDER_PATTERN, (match, path: string) => {
            const resolved = resolvePath(path, scope)
            if (resolved === undefined) {
                return match
            }
            if (typeof resolved === 'object') {
                return JSON.stringify(resolved)
            }
            return String(resolved)
        })
    }
    if (Array.isArray(value)) {
        return value.map((item) => resolveTemplates(item, scope))
    }
    if (value !== null && typeof value === 'object') {
        const result: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value)) {
            result[key] = resolveTemplates(item, scope)
        }
        return result
    }
    return value
}

/**
 * 按点分路径取值
 *
 * @param path 形如 input.email / context.total
 * @param scope 解析作用域
 * @returns 解析到的值
 */
function resolvePath(path: string, scope: TemplateScope): unknown {
    const [root, ...rest] = path.split('.')
    switch (root) {
        case 'input':
            return dig(scope.input, rest)
        case 'context': {
            const key = rest[0]
            if (key == null) {
                return undefined
            }
            return dig(scope.context.get(key), rest.slice(1))
        }
        case 'node':
            return dig(scope.node, rest)
        case 'flow':
            return dig(scope.flow, rest)
        case 'run':
            return dig({ id: scope.context.instanceId }, rest)
        case 'now':
            // 动态时间变量：解析时实时取当前时间，插件参数可直接引用
            return dig(nowScope(), rest)
        default:
            return undefined
    }
}

/**
 * 动态时间变量作用域（每次解析时实时计算）
 *
 * @returns 当前日期 / 日期时间
 */
function nowScope(): Record<string, string> {
    const now = new Date()
    const pad = (value: number): string => String(value).padStart(2, '0')
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    const datetime = `${date} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
    return { date, datetime }
}

/**
 * 沿键路径逐层取值
 *
 * @param source 起点值
 * @param keys 键路径
 * @returns 取到的值，取不到返回 undefined
 */
function dig(source: unknown, keys: string[]): unknown {
    let current = source
    for (const key of keys) {
        if (current === null || current === undefined || typeof current !== 'object') {
            return undefined
        }
        current = (current as Record<string, unknown>)[key]
    }
    return current
}
