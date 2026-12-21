/**
 * 文档转换图片落盘测试
 *
 * 覆盖：docx 转换图片落盘 data/images（唯一命名、md 内嵌绝对路径引用）、
 * 同图多处引用自动复用（唯一性）、重新转换清理孤儿图片、
 * cleanupDocImages 源文档删除清理、无图文档不残留图片。
 *
 * 用 jszip 构造最小 docx 样本（文本段 + w:drawing 引用同一张 1x1 PNG），
 * 走 mammoth 完整转换链路验证。
 */

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import TurndownService from 'turndown'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''

/** mock 文件根目录（指向临时工作区） */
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

/** mock 嵌入引擎：避免 onnx 加载依赖 */
vi.mock('../src/main/services/kb-embedder', () => ({
    embed: async (_text: string) => new Float32Array([0.62, 0.5, 0.5, 0.31]),
    batchEmbed: async (_texts: string[]) =>
        Array.from({ length: _texts.length }, () => new Float32Array([0.62, 0.5, 0.5, 0.31])),
    getModelInfo: () => ({ model_name: 'mock', dimension: 4, ready: false, model_path: '' })
}))

import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import { cleanupDocImages, convertDocs } from '../src/main/services/doc-convert.service'
import { getImagesDir } from '../src/main/utils/app-data-path'
import { corexFileUrl, renderMarkdown } from '../src/renderer/src/utils/markdown'

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/** 1x1 透明 PNG 字节 */
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
)

/** docx 包内容类型（声明自定义 default rels/xml/png） */
const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

/** 包级关系（指向主文档） */
const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

/** 文档级关系（指向媒体图片 image1.png） */
const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>`

/** 单张图 drawing 片段（DML，r:embed 指向 rId5 图片） */
const DRAWING_XML = `
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="100" cy="100"/>
          <wp:docPr id="1" name="image1.png"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="1" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill>
                <pic:spPr/>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>`

/**
 * 构造最小 docx 文档 XML（文本段 + 按需插入若干图片引用）
 *
 * @param text 文档文本
 * @param imageCount 图片引用个数（同一张 media）
 * @param imageInTable 是否将图片放入无表头表格
 * @param extraBody 附加的文档结构，用于异常表格回归
 * @returns document.xml 内容
 * @author xiangwei
 */
function documentXml(
    text: string,
    imageCount: number,
    imageInTable: boolean,
    extraBody: string
): string {
    const paragraphs = [`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`]
    for (let i = 0; i < imageCount; i += 1) {
        const paragraph = `<w:p><w:r>${DRAWING_XML}</w:r></w:p>`
        paragraphs.push(
            imageInTable ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph
        )
    }
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${paragraphs.join('\n    ')}
    ${extraBody}
  </w:body>
</w:document>`
}

/**
 * 生成最小 docx（jszip 打包）
 *
 * @param text 文档文本
 * @param imageCount 图片引用个数
 * @param imageInTable 是否将图片放入表格
 * @param extraBody 附加的文档结构
 * @returns docx 字节
 * @author xiangwei
 */
async function buildDocx(
    text: string,
    imageCount = 0,
    imageInTable = false,
    extraBody = ''
): Promise<Buffer> {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', CONTENT_TYPES_XML)
    zip.file('_rels/.rels', RELS_XML)
    zip.file('word/document.xml', documentXml(text, imageCount, imageInTable, extraBody))
    zip.file('word/_rels/document.xml.rels', DOC_RELS_XML)
    if (imageCount > 0) {
        zip.file('word/media/image1.png', TINY_PNG)
    }
    return zip.generateAsync({ type: 'nodebuffer' })
}

/** 列出 images 目录下指定前缀的文件名 */
function listImageNames(prefix: string): string[] {
    const dir = getImagesDir()
    if (!existsSync(dir)) {
        return []
    }
    return readdirSync(dir).filter((name) => name.startsWith(prefix))
}

/** 转换临时工作区 */
let workspace = ''

beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'corex convert image (test)-'))
    workspace = join(tempRoot, 'work')
    mkdirSync(workspace, { recursive: true })
    hoisted.root = workspace
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(() => {
    vi.restoreAllMocks()
    closeDatabaseConnection()
    if (tempRoot) {
        rmSync(tempRoot, { recursive: true, force: true })
        tempRoot = ''
    }
})

describe('docx 转换图片落盘', () => {
    it('图片落盘 data/images 且 md 内嵌绝对路径引用', async () => {
        const docx = join(workspace, '报告.docx')
        writeFileSync(docx, await buildDocx('正文内容', 1))

        const result = await convertDocs([docx])
        expect(result.ok).toBe(1)

        const md = readFileSync(join(workspace, '报告.md'), 'utf-8')
        const images = listImageNames('报告_')
        expect(images.length).toBe(1)
        expect(images[0]).toMatch(/^报告_[0-9a-f]{12}_[0-9a-f]{12}\.png$/)
        const imagePath = join(getImagesDir(), images[0]).replace(/\\/g, '/')
        expect(md).toContain(`![](<${imagePath}>)`)
        expect(readFileSync(imagePath)).toEqual(TINY_PNG)
        if (process.platform === 'win32') {
            expect(renderMarkdown(md)).toContain(`<img src="${corexFileUrl(imagePath)}"`)
        }
    })

    it('同一张图多处引用自动复用同一文件（唯一性）', async () => {
        const docx = join(workspace, '报告.docx')
        writeFileSync(docx, await buildDocx('同图多处', 3))

        const result = await convertDocs([docx])
        expect(result.ok).toBe(1)

        const md = readFileSync(join(workspace, '报告.md'), 'utf-8')
        const refs = md.match(/!\[\]\(<[^>]+>\)/g) ?? []
        expect(refs.length).toBe(3)
        // 三次引用指向同一文件（hash 去重）
        expect(new Set(refs).size).toBe(1)
        expect(listImageNames('报告_').length).toBe(1)
    })

    it('重新转换后清理未引用的旧图片（孤儿 GC）', async () => {
        const docx = join(workspace, '报告.docx')
        // 第一轮：带图
        writeFileSync(docx, await buildDocx('带图版本', 1))
        expect((await convertDocs([docx])).ok).toBe(1)
        // 手动制造第二张不同内容图片文件（模拟上一轮的残留），
        // 再以纯文本重新转换 → 旧图应全被清理
        const previousImage = listImageNames('报告_')[0]
        const orphanName = previousImage.replace(/[0-9a-f]{12}\.png$/, 'aaaaaaaaaaaa.png')
        writeFileSync(join(getImagesDir(), orphanName), TINY_PNG)
        writeFileSync(docx, await buildDocx('纯文本版本', 0))
        expect((await convertDocs([docx])).ok).toBe(1)

        const result = listImageNames('报告_')
        expect(result.length).toBe(0)
        const md = readFileSync(join(workspace, '报告.md'), 'utf-8')
        expect(md).not.toContain('![')
    })

    it('cleanupDocImages 清除指定源文档的图片（源文档删除链）', async () => {
        const docx = join(workspace, '批量图.docx')
        writeFileSync(docx, await buildDocx('批量场景', 2))
        expect((await convertDocs([docx])).ok).toBe(1)
        expect(listImageNames('批量图_').length).toBe(1)

        await cleanupDocImages(docx)
        expect(listImageNames('批量图_').length).toBe(0)
    })

    it('不同目录同名文档重新转换和删除时保留另一文档的图片', async () => {
        const otherDir = join(workspace, '另一目录')
        mkdirSync(otherDir)
        const first = join(workspace, '报告.docx')
        const second = join(otherDir, '报告.docx')
        writeFileSync(first, await buildDocx('第一份', 1))
        writeFileSync(second, await buildDocx('第二份', 1))
        expect((await convertDocs([first, second])).ok).toBe(2)
        const images = listImageNames('报告_')
        expect(images).toHaveLength(2)
        const secondMd = readFileSync(join(otherDir, '报告.md'), 'utf-8')
        const secondImage = images.find((name) => secondMd.includes(name))!
        const secondPath = join(getImagesDir(), secondImage)

        writeFileSync(first, await buildDocx('第一份改为无图'))
        expect((await convertDocs([first])).ok).toBe(1)
        expect(listImageNames('报告_')).toEqual([secondImage])
        expect(existsSync(secondPath)).toBe(true)

        writeFileSync(first, await buildDocx('第一份重新带图', 1))
        expect((await convertDocs([first])).ok).toBe(1)
        await cleanupDocImages(first)
        expect(listImageNames('报告_')).toEqual([secondImage])
        expect(readFileSync(secondPath)).toEqual(TINY_PNG)
        expect(readFileSync(join(otherDir, '报告.md'), 'utf-8')).toBe(secondMd)
    })

    it('无表头 Word 表格内的图片在转换后仍可预览', async () => {
        const docx = join(workspace, '表格图.docx')
        writeFileSync(docx, await buildDocx('表格中的图', 1, true))
        expect((await convertDocs([docx])).ok).toBe(1)
        const md = readFileSync(join(workspace, '表格图.md'), 'utf-8')
        expect(md).toContain('<table>')
        expect(md).toContain('<img src=')
        const imagePath = join(getImagesDir(), listImageNames('表格图_')[0])
        expect(readFileSync(imagePath)).toEqual(TINY_PNG)
        if (process.platform === 'win32') {
            expect(renderMarkdown(md)).toContain(`<img src="${corexFileUrl(imagePath)}"`)
        }
    })

    it('零行表格不阻断整篇转换，保留正文、正常表格与图片', async () => {
        const docx = join(workspace, '空表兼容.docx')
        const extra = `<w:tbl/>
            <w:p><w:r><w:t>空表之后正文</w:t></w:r></w:p>
            <w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>字段</w:t></w:r></w:p></w:tc></w:tr>
                <w:tr><w:tc><w:p><w:r><w:t>正常数据</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:tbl/>`
        writeFileSync(docx, await buildDocx('空表之前正文', 1, false, extra))
        const result = await convertDocs([docx])
        expect(result.ok).toBe(1)
        const md = readFileSync(join(workspace, '空表兼容.md'), 'utf-8')
        expect(md).toContain('空表之前正文')
        expect(md).toContain('空表之后正文')
        expect(md).toMatch(/\|\s*字段\s*\|\s*\| --- \|\s*\|\s*正常数据\s*\|/)
        expect(md).toContain('![](')
        expect(listImageNames('空表兼容_')).toHaveLength(1)
    })

    it('嵌套零行表格不影响外层表格文字与图片', async () => {
        const docx = join(workspace, '嵌套空表.docx')
        const extra = `<w:tbl><w:tr><w:tc>
            <w:p><w:r><w:t>外层单元格</w:t></w:r></w:p><w:tbl/>
            <w:p><w:r>${DRAWING_XML}</w:r></w:p>
            </w:tc></w:tr></w:tbl>`
        writeFileSync(docx, await buildDocx('正文', 1, true, extra))
        expect((await convertDocs([docx])).ok).toBe(1)
        const md = readFileSync(join(workspace, '嵌套空表.md'), 'utf-8')
        expect(md).toContain('外层单元格')
        expect(md).toContain('<img src=')
        expect(listImageNames('嵌套空表_')).toHaveLength(1)
    })

    it('Markdown转换失败时保留上一版产物与其图片', async () => {
        const docx = join(workspace, '失败保留.docx')
        writeFileSync(docx, await buildDocx('已转换正文', 1))
        expect((await convertDocs([docx])).ok).toBe(1)
        const mdPath = join(workspace, '失败保留.md')
        const previous = readFileSync(mdPath, 'utf-8')
        const images = listImageNames('失败保留_')
        writeFileSync(docx, await buildDocx('新版本无图'))
        vi.spyOn(TurndownService.prototype, 'turndown').mockImplementationOnce(() => {
            throw new Error('模拟 Markdown 转换失败')
        })
        expect((await convertDocs([docx])).failed).toBe(1)
        expect(readFileSync(mdPath, 'utf-8')).toBe(previous)
        expect(listImageNames('失败保留_')).toEqual(images)
    })

    it('产物写入失败时保留旧图片，修复目标后重试成功再清理', async () => {
        const docx = join(workspace, '落盘失败.docx')
        writeFileSync(docx, await buildDocx('旧版有图', 1))
        expect((await convertDocs([docx])).ok).toBe(1)
        const mdPath = join(workspace, '落盘失败.md')
        const images = listImageNames('落盘失败_')
        writeFileSync(docx, await buildDocx('新版无图'))
        // 夹具产物改成目录，跨平台稳定模拟无法写入目标。
        rmSync(mdPath)
        mkdirSync(mdPath)
        expect((await convertDocs([docx])).failed).toBe(1)
        expect(listImageNames('落盘失败_')).toEqual(images)
        rmSync(mdPath, { recursive: true })
        expect((await convertDocs([docx])).ok).toBe(1)
        expect(listImageNames('落盘失败_')).toHaveLength(0)
    })

    it('无图文档不产生图片文件', async () => {
        const docx = join(workspace, '纯文本.docx')
        writeFileSync(docx, await buildDocx('只有文本'))
        expect((await convertDocs([docx])).ok).toBe(1)
        expect(listImageNames('纯文本_').length).toBe(0)
    })
})
