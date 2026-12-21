/**
 * 内置「创建文件」插件测试
 *
 * 覆盖：首次创建写入内容、文件已存在时跳过创建（不覆盖既有内容）。
 */

import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { buildContext, type CapabilityDeps } from '../src/main/plugins/capabilities'
import { RunContext } from '../src/main/flow/run-context'
import { scanPluginDirectory } from '../src/main/plugins/loader'
import type { FlowPlugin, PluginEvent } from '../src/main/plugins/types'

/** 从分发包加载「创建文件」插件（内置插件已全量外部化） */
const writeFilePlugin = scanPluginDirectory(join(process.cwd(), 'plugins')).plugins.find(
    (plugin) => plugin.key === 'builtin.write-file'
) as FlowPlugin

/** 构造最小插件事件 */
function makeEvent(params: Record<string, unknown>): PluginEvent {
    return {
        event: { id: 0, type: 'start' },
        node: { key: 'node', name: '节点', type: 'start' },
        flow: { id: 1, name: '流程', versionNo: 1 },
        run: new RunContext({
            instanceId: 1,
            input: {},
            abortSignal: new AbortController().signal,
            writeLog: () => undefined
        }),
        binding: { params, onError: 'abort' }
    }
}

/** 组装声明 file 能力的插件上下文 */
function makeCtx(root: string): ReturnType<typeof buildContext> {
    return buildContext(writeFilePlugin, makeEvent({}).run, {
        getFileRoot: () => root
    } satisfies CapabilityDeps)
}

describe('内置「创建文件」插件', () => {
    it('首次创建写入内容，父目录不存在时自动创建', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-write-file-'))
        try {
            const result = writeFilePlugin.handle(
                makeEvent({ path: 'a/b/hello.txt', content: '你好' }),
                makeCtx(root)
            )
            expect(result).toEqual({ ok: true })
            expect(readFileSync(join(root, 'a/b/hello.txt'), 'utf-8')).toBe('你好')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('文件已存在时跳过创建，不覆盖既有内容', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-write-file-'))
        try {
            const ctx = makeCtx(root)
            const first = writeFilePlugin.handle(
                makeEvent({ path: 'keep.txt', content: '原始内容' }),
                ctx
            )
            expect(first).toEqual({ ok: true })
            // 再次执行同一路径：应跳过，保留原始内容
            const second = writeFilePlugin.handle(
                makeEvent({ path: 'keep.txt', content: '新内容' }),
                ctx
            )
            expect(second).toEqual({ ok: true })
            expect(readFileSync(join(root, 'keep.txt'), 'utf-8')).toBe('原始内容')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })
})
