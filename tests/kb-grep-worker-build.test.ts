/**
 * 验证 electron-vite 自动生成的工作线程入口能随构建产物迁移，无需运行真实应用。
 *
 * @author xiangwei
 */

import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { build } from 'electron-vite'
import type { createGrepRegexMatcher } from '../src/main/services/kb-grep-worker-client'

/** 本测试创建的临时目录，仅用于搜索模块构建。 */
let temporaryRoot = ''

afterEach(() => {
    if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true })
    vi.unstubAllEnvs()
})

it('工作线程随产物打包，移动目录后仍可执行搜索', async () => {
    vi.stubEnv('NODE_ENV', process.env.NODE_ENV)
    vi.stubEnv('NODE_ENV_ELECTRON_VITE', process.env.NODE_ENV_ELECTRON_VITE)
    temporaryRoot = mkdtempSync(join(tmpdir(), 'corex-grep-build-'))
    const output = join(temporaryRoot, 'build')
    const relocated = join(temporaryRoot, 'relocated')
    const configFile = join(temporaryRoot, 'electron.vite.config.mjs')
    const config = {
        main: {
            build: {
                outDir: output,
                emptyOutDir: false,
                rollupOptions: {
                    input: resolve('src/main/services/kb-grep-worker-client.ts'),
                    output: { format: 'cjs', entryFileNames: 'grep-client.cjs' }
                }
            }
        }
    }
    writeFileSync(configFile, `export default ${JSON.stringify(config)}`)
    await build({ configFile, logLevel: 'silent', ignoreConfigWarning: true })
    renameSync(output, relocated)
    const load = createRequire(import.meta.url)
    const client = load(join(relocated, 'grep-client.cjs')) as {
        createGrepRegexMatcher: typeof createGrepRegexMatcher
    }
    const matcher = await client.createGrepRegexMatcher({ query: '^needle', useRegex: true })
    try {
        await expect(matcher.match('first\nneedle 😀')).resolves.toEqual({
            lines: [{ line: 2, text: 'needle 😀', spans: [{ start: 0, end: 6 }] }],
            total: 1
        })
    } finally {
        await matcher.dispose()
    }
}, 10000)
