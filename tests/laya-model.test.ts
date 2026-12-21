/**
 * Laya 决策模型文件管理测试
 *
 * 覆盖：未安装状态判定、合法 zip 安装（含顶层目录形态）、缺文件 zip 拒绝且不落目录、
 * 卸载后恢复未安装。核心逻辑不依赖 electron（目录由调用方传入）。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import AdmZip from 'adm-zip'
import {
    getLayaFileStatus,
    installLayaModelFiles,
    removeLayaModelFiles,
    LAYA_MODEL_DIR_NAME
} from '../src/main/laya/laya-model'

/** 模型根目录（每个用例独立临时目录） */
let modelsDir = ''

beforeEach(() => {
    modelsDir = mkdtempSync(join(tmpdir(), 'corex-laya-model-'))
})

afterEach(() => {
    rmSync(modelsDir, { recursive: true, force: true })
})

/**
 * 生成测试 zip
 *
 * @param files 相对路径 → 内容
 * @param zipPath 输出 zip 路径
 */
function makeZip(files: Record<string, string>, zipPath: string): void {
    const zip = new AdmZip()
    for (const [name, content] of Object.entries(files)) {
        zip.addFile(name, Buffer.from(content, 'utf8'))
    }
    zip.writeZip(zipPath)
}

/** 合法的模型文件集 */
function validFiles(prefix = ''): Record<string, string> {
    return {
        [`${prefix}encoder.onnx`]: 'encoder',
        [`${prefix}head.onnx`]: 'head',
        [`${prefix}rl_agent_config.json`]: '{}',
        [`${prefix}tokenizer.json`]: '{}'
    }
}

describe('getLayaFileStatus', () => {
    it('未安装时 installed=false', () => {
        const status = getLayaFileStatus(modelsDir)
        expect(status.installed).toBe(false)
        expect(status.dir).toBe(join(modelsDir, LAYA_MODEL_DIR_NAME))
    })
})

describe('installLayaModelFiles', () => {
    it('安装合法 zip（带顶层目录）后就绪', () => {
        const zipPath = join(modelsDir, 'laya-model.zip')
        makeZip(validFiles('laya-model/'), zipPath)
        const status = installLayaModelFiles(modelsDir, zipPath)
        expect(status.installed).toBe(true)
        expect(existsSync(join(modelsDir, LAYA_MODEL_DIR_NAME, 'encoder.onnx'))).toBe(true)
        expect(existsSync(join(modelsDir, LAYA_MODEL_DIR_NAME, 'tokenizer.json'))).toBe(true)
    })

    it('支持 tokenizer/ 子目录布局', () => {
        const zipPath = join(modelsDir, 'laya-model.zip')
        const files = validFiles()
        delete (files as Record<string, string>)['tokenizer.json']
        makeZip({ ...files, 'tokenizer/tokenizer.json': '{}' }, zipPath)
        const status = installLayaModelFiles(modelsDir, zipPath)
        expect(status.installed).toBe(true)
    })

    it('缺文件 zip 拒绝安装且不落目录', () => {
        const zipPath = join(modelsDir, 'bad.zip')
        makeZip({ 'encoder.onnx': 'only-encoder' }, zipPath)
        expect(() => installLayaModelFiles(modelsDir, zipPath)).toThrow(/不是有效的 Laya 模型/)
        expect(existsSync(join(modelsDir, LAYA_MODEL_DIR_NAME))).toBe(false)
    })

    it('压缩包不存在时报错', () => {
        expect(() => installLayaModelFiles(modelsDir, join(modelsDir, 'missing.zip'))).toThrow(
            /压缩包不存在/
        )
    })
})

describe('removeLayaModelFiles', () => {
    it('安装后卸载恢复未安装；未安装时卸载报错', () => {
        const zipPath = join(modelsDir, 'laya-model.zip')
        makeZip(validFiles(), zipPath)
        installLayaModelFiles(modelsDir, zipPath)
        const removed = removeLayaModelFiles(modelsDir)
        expect(removed.installed).toBe(false)
        expect(() => removeLayaModelFiles(modelsDir)).toThrow(/尚未安装/)
    })
})
