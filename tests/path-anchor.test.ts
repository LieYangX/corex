/**
 * 路径锚定测试（MCP 工具 / file:// 资源 / corex-file 预览协议共用规则）
 *
 * 覆盖：三个允许根（文件管理根 / AI 暂存区 / 图片资源目录）放行、越界拒绝、
 * resolveAllowedPath 越界抛错、大小写与内容无关。
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''

/** mock 文件根目录 */
const hoisted = vi.hoisted(() => ({ root: '' }))

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    }
}))

vi.mock('../src/main/services/settings.service', () => ({
    getFileRoot: () => hoisted.root
}))

import { getImagesDir } from '../src/main/utils/app-data-path'
import { getAiStagingDir, isAllowedPath, resolveAllowedPath } from '../src/main/utils/path-anchor'

beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'corex-path-anchor-'))
    hoisted.root = join(tempRoot, 'work')
})

afterEach(() => {
    if (tempRoot) {
        rmSync(tempRoot, { recursive: true, force: true })
    }
})

describe('路径锚定', () => {
    it('三个允许根（文件管理根 / AI 暂存区 / 图片目录）均放行', () => {
        expect(isAllowedPath(hoisted.root)).toBe(true)
        expect(isAllowedPath(join(hoisted.root, 'docs', 'a.md'))).toBe(true)
        expect(isAllowedPath(getAiStagingDir())).toBe(true)
        expect(isAllowedPath(join(getAiStagingDir(), '任务A', '草稿.md'))).toBe(true)
        expect(isAllowedPath(getImagesDir())).toBe(true)
        expect(isAllowedPath(join(getImagesDir(), '报告_ab12cd34ef56.png'))).toBe(true)
    })

    it('越界路径拒绝（项目根其它目录 / 系统目录）', () => {
        expect(isAllowedPath(tempRoot)).toBe(false)
        expect(isAllowedPath(join(tempRoot, 'data', 'logs'))).toBe(false)
        expect(isAllowedPath('C:\\Windows\\System32\\calc.exe')).toBe(false)
    })

    it('resolveAllowedPath 越界抛错，合法路径原样解析', () => {
        const inside = join(getImagesDir(), 'x.png')
        expect(resolveAllowedPath(inside)).toBe(inside)
        expect(() => resolveAllowedPath(join(tempRoot, '..'))).toThrow(/路径越界/)
    })
})
