/**
 * 脚手架生成包验证
 *
 * 用脚手架模板（embed / flow）动态生成插件包到临时目录，
 * 验证：模板可被 loader 正常扫描加载、类型注册表按类型校验入口函数通过、
 * __KEY__ 占位被替换、SDK 自动附带。
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { scanPluginDirectory } from '../src/main/plugins/loader'

/** SDK 源 */
const SDK_SOURCE = join(process.cwd(), 'plugins', '_templates', '_sdk', 'plugin-sdk.js')

/**
 * 按脚手架逻辑生成插件包到临时插件根目录
 *
 * @param template 模板名（embed / flow）
 * @param key 插件 key
 * @returns 临时插件根目录（内含生成的插件包子目录）
 */
function generatePackage(template: string, key: string): string {
    const root = mkdtempSync(join(tmpdir(), 'corex-scaffold-'))
    const target = join(root, key)
    mkdirSync(target, { recursive: true })
    cpSync(join(process.cwd(), 'plugins', '_templates', template), target, { recursive: true })
    for (const name of ['manifest.json', 'index.js', 'page/index.html']) {
        const file = join(target, name)
        if (!existsSync(file)) {
            continue
        }
        const content = readFileSync(file, 'utf-8').replaceAll('__KEY__', key)
        writeFileSync(file, content, 'utf-8')
    }
    cpSync(SDK_SOURCE, join(target, 'plugin-sdk.js'))
    return root
}

describe('脚手架生成包可加载', () => {
    it('embed 模板生成的包被 loader 加载且入口函数可用', () => {
        const root = generatePackage('embed', 'demo.page')
        try {
            const { plugins, errors } = scanPluginDirectory(root)
            expect(errors).toEqual([])
            const demo = plugins.find((p) => p.key === 'demo.page')
            expect(demo).toBeDefined()
            expect(demo?.type).toBe('embed')
            expect(demo?.page).toBe('page/index.html')
            expect(demo?.apiVersion).toBe(2)
            // 入口函数（loader 透传 invoke）可用，invokePage 按注册表动态调用
            expect(typeof demo?.invoke).toBe('function')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('flow 模板生成的包被 loader 加载且入口函数可用', () => {
        const root = generatePackage('flow', 'demo.flow')
        try {
            const { plugins, errors } = scanPluginDirectory(root)
            expect(errors).toEqual([])
            const demo = plugins.find((p) => p.key === 'demo.flow')
            expect(demo).toBeDefined()
            expect(demo?.type).toBe('flow')
            expect(typeof demo?.handle).toBe('function')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })
})
