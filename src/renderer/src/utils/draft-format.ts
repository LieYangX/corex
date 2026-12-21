/** 自动识别只在有明确格式特征时切换；结果为空时保留当前类型。 */
export function detectDraftExtension(content: string): string | undefined {
    const head = content.slice(0, 8192).trimStart()
    if (!head) return

    const pythonStart = head.replace(/^(?:#[^\n]*\n\s*)+/, '')
    if (
        /^#![^\n]*\bpython\d*(?:\.\d+)?\b/.test(head) ||
        /^(?:async\s+)?def\s+\w+\s*\([^\n]*\)\s*(?:->[^\n:]+)?\s*:/.test(pythonStart)
    ) {
        return 'py'
    }
    if (/^#![^\n]*\b(?:bash|sh|zsh)\b/.test(head)) return 'sh'
    if (/^#![^\n]*\bnode\b/.test(head)) return 'js'
    if (/^(?:#{1,6}\s|```|~~~|>\s)/.test(head)) return 'md'
    if (head.startsWith('{') || head.startsWith('[')) {
        if (/^\[[\w .-]+\][ \t]*\r?\n\s*[\w.-]+\s*=/.test(head)) return 'ini'
        // shortcut: JSON 只验证不超过 524288 个字符的对象或数组，其余可手动选择类型。
        if (content.length <= 512 * 1024) {
            try {
                JSON.parse(content.trim())
                return 'json'
            } catch {
                return
            }
        }
        return
    }

    if (/^<\?xml\s/i.test(head)) return 'xml'
    if (/^<template[\s>]/i.test(head) && /<(?:script|style)[\s>]/i.test(head)) return 'vue'
    if (
        /^<!doctype\s+html\b|^<(?:html|head|body|main|div|p|h[1-6]|style|script|table|form)[\s>]/i.test(
            head
        )
    ) {
        return 'html'
    }
    const root = /^<([A-Za-z_][\w.:-]*)[\s>]/.exec(head)?.[1]
    if (root && head.trimEnd().endsWith(`</${root}>`)) return 'xml'

    const statement = head.replace(/^(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)+/, '')
    if (
        /^(?:select\s+[^;]+(?:\bfrom\s+\S|;)|(?:create|alter|drop)\s+(?:table|view|index|schema|database)\s+\S|insert\s+into\s+\S|delete\s+from\s+\S|update\s+\S+\s+set\s+\S)/i.test(
            statement
        )
    ) {
        return 'sql'
    }

    if (
        /^(?:package\s+(?:\w+\.)+\w+\s*;|public\s+(?:(?:final|abstract)\s+)?class\s+\w+)/m.test(
            head
        )
    ) {
        return 'java'
    }
    if (
        /^\s*(?:export\s+)?(?:interface\s+\w+\s*\{|type\s+\w+\s*=|(?:const|let|var)\s+[\w$]+\s*:\s*[^=\n]+\s*=)/m.test(
            head
        )
    ) {
        return 'ts'
    }
    if (
        /^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=|^(?:export\s+)?(?:async\s+)?function\s+\w+\s*\(/m.test(
            head
        )
    ) {
        return 'js'
    }
    if (/^[.#:@a-z][\w\s.:,#>+~@-]*\{\s*[\w-]+\s*:[^\n{};]+;/i.test(head)) return 'css'

    const key = /^[\w.-]+:[ \t]+[^\s#].*$/gm
    if (/^[\w.-]+:[ \t]+/.test(head) && (head.match(key)?.length ?? 0) >= 2) return 'yaml'
    return undefined
}
