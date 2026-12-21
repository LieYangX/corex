/**
 * 知识库本地模型安装测试（设置页「智能检索」开关联动）
 *
 * 覆盖：模型目录解析（用户安装优先于随包资源）、状态判定（就绪 / bothReady）、
 * zip 安装（含顶层目录与直接铺开两种打包形态）、非法压缩包拒绝且不落目录。
 * electron（app / dialog）以临时目录 mock，不触碰真实资源。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import AdmZip from 'adm-zip'
import {
    getKbLocalModelStatus,
    getKbLocalModelsStatus,
    installKbModel,
    removeKbLocalModel
} from '../src/main/rag/model-install.service'
import { getUserModelsDir, resolveModelDir } from '../src/main/rag/model-paths'

/** 临时应用数据根（mock electron 指向，隔离 data/models 与随包 resources） */
let tempRoot = ''

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    },
    dialog: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] })
    }
}))

/** 改写模型就绪所需文件（与 isRewriteModelReady 清单一致） */
const REWRITE_FILES = [
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
    'config.json',
    'tokenizer.json',
    'tokenizer_config.json'
]

/**
 * 在指定目录写入模型必要文件
 *
 * @param dir 模型目录
 */
function seedModelFiles(dir: string): void {
    for (const file of REWRITE_FILES) {
        const target = join(dir, file)
        mkdirSync(join(target, '..'), { recursive: true })
        writeFileSync(target, 'x', 'utf-8')
    }
}

/**
 * 生成模型 zip 安装包
 *
 * @param zipPath 输出 zip 路径
 * @param nested 是否包含顶层目录（kb-rewrite-model/...）
 * @param files 相对模型根的文件清单
 */
function buildZip(zipPath: string, nested: boolean, files: string[]): void {
    const zip = new AdmZip()
    for (const file of files) {
        zip.addFile(nested ? join('kb-rewrite-model', file) : file, Buffer.from('x'))
    }
    zip.writeZip(zipPath)
}

describe('知识库模型安装（智能检索联动）', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-kb-model-'))
    })

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('模型目录解析：用户安装（data/models）优先于随包 resources', () => {
        // 随包资源存在
        seedModelFiles(join(tempRoot, 'resources', 'kb-rewrite-model'))
        expect(resolveModelDir('kb-rewrite-model')).toBe(
            join(tempRoot, 'resources', 'kb-rewrite-model')
        )
        // 用户安装后优先取用户目录
        seedModelFiles(join(getUserModelsDir(), 'kb-rewrite-model'))
        expect(resolveModelDir('kb-rewrite-model')).toBe(
            join(getUserModelsDir(), 'kb-rewrite-model')
        )
        expect(getKbLocalModelStatus('rewrite').userInstalled).toBe(true)
    })

    it('状态判定：缺失时 bothReady 为 false，就绪后为 true', () => {
        expect(getKbLocalModelsStatus().bothReady).toBe(false)

        seedModelFiles(join(tempRoot, 'resources', 'kb-rewrite-model'))
        const rewrite = getKbLocalModelStatus('rewrite')
        expect(rewrite.ready).toBe(true)
        expect(rewrite.userInstalled).toBe(false)
        // 仅一个就绪：仍不允许开启
        expect(getKbLocalModelsStatus().bothReady).toBe(false)
    })

    it('zip 安装：含顶层目录（Compress-Archive 产物）解压落位并就绪', async () => {
        const zipPath = join(tempRoot, 'kb-rewrite-model.zip')
        buildZip(zipPath, true, REWRITE_FILES)
        const status = await installKbModel('rewrite', zipPath)
        expect(status.ready).toBe(true)
        expect(status.userInstalled).toBe(true)
        expect(existsSync(join(status.dir, 'onnx', 'encoder_model_quantized.onnx'))).toBe(true)
        // 临时 staging 目录已清理
        expect(existsSync(join(getUserModelsDir(), '.staging-kb-rewrite-model-x'))).toBe(false)
    })

    it('zip 安装：文件直接铺开（无顶层目录）同样可识别', async () => {
        const zipPath = join(tempRoot, 'flat.zip')
        buildZip(zipPath, false, REWRITE_FILES)
        const status = await installKbModel('rewrite', zipPath)
        expect(status.ready).toBe(true)
    })

    it('非法压缩包：缺少必要文件时拒绝且不落安装目录', async () => {
        const zipPath = join(tempRoot, 'bad.zip')
        buildZip(zipPath, true, ['config.json', 'README.md'])
        await expect(installKbModel('rewrite', zipPath)).rejects.toThrow('缺少')
        expect(existsSync(join(getUserModelsDir(), 'kb-rewrite-model'))).toBe(false)
        // 临时目录也被清理
        const leftovers = existsSync(getUserModelsDir())
            ? readdirSync(getUserModelsDir()).filter((name) => name.startsWith('.staging-'))
            : []
        expect(leftovers).toHaveLength(0)
    })

    it('卸载：删除用户安装副本后回落到内置；两者都在时一并删除', async () => {
        // 内置资源 + 用户安装副本并存：删除先清用户副本、再清随包资源
        seedModelFiles(join(tempRoot, 'resources', 'kb-rewrite-model'))
        const zipPath = join(tempRoot, 'kb-rewrite-model.zip')
        buildZip(zipPath, true, REWRITE_FILES)
        await installKbModel('rewrite', zipPath)
        expect(getKbLocalModelStatus('rewrite').userInstalled).toBe(true)

        const after = await removeKbLocalModel('rewrite')
        expect(after.ready).toBe(false)
        expect(existsSync(join(getUserModelsDir(), 'kb-rewrite-model'))).toBe(false)
        expect(existsSync(join(tempRoot, 'resources', 'kb-rewrite-model'))).toBe(false)
        // 未安装时再删：明确报错
        await expect(removeKbLocalModel('rewrite')).rejects.toThrow('尚未安装')

        // 无内置资源时（rerank 未内置）：卸载后为未就绪
        const rerankZip = join(tempRoot, 'kb-rerank-model.zip')
        const zip = new AdmZip()
        for (const file of [
            'onnx/model_quantized.onnx',
            'config.json',
            'tokenizer.json',
            'tokenizer_config.json'
        ]) {
            zip.addFile(join('kb-rerank-model', file), Buffer.from('x'))
        }
        zip.writeZip(rerankZip)
        await installKbModel('rerank', rerankZip)
        expect(getKbLocalModelStatus('rerank').ready).toBe(true)
        const removed = await removeKbLocalModel('rerank')
        expect(removed.ready).toBe(false)
        expect(getKbLocalModelsStatus().bothReady).toBe(false)
    })

    it('压缩包不存在：直接报错', async () => {
        await expect(installKbModel('rerank', join(tempRoot, 'missing.zip'))).rejects.toThrow(
            '压缩包不存在'
        )
    })
})
