#!/usr/bin/env node
/**
 * 3D 彩色图标后处理：色相键控去背 + 裁剪归一化 + 双主题对照图
 *
 * 用法：node scripts/gen-3d-icons.mjs [清单路径]
 * 清单默认取 scripts/icon-sets.json，格式见该文件。
 *
 * 处理链路：读原始 RGBA → 键控转透明 + 边缘去色溢 → 按 alpha 包围盒裁剪
 * → 等比归一化到统一透明画布 → 写入 assets/<组名>/ → 输出浅/深双主题对照图。
 *
 * 生成环节走 byted-ark-seedream-skill，提示词模板与键控底色选色规则见 CLAUDE.md
 * 「彩色 3D 图标（身份位专用）」。
 */
import sharp from 'sharp'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ASSETS = path.join(PROJECT_ROOT, 'src/renderer/src/assets')

/** 输出画布尺寸（40px 展示 @4x 余量） */
const CANVAS = 160
/** 主体在画布中的四周留白比例 */
const PADDING = 0.06
/** 完全判为背景的键控强度阈值 */
const KEY_FULL = 120
/** 完全判为主体的键控强度阈值 */
const KEY_NONE = 25
/** alpha 大于该值才算主体，避开键控残留的极淡噪点 */
const MIN_ALPHA = 24

/**
 * 键控策略表
 * keyness 返回该像素「像背景的程度」，despill 把半透明边缘的底色溢出去掉
 */
const KEYS = {
    /** 纯绿底：背景 G 远高于 R/B */
    green: {
        keyness: (r, g, b) => g - Math.max(r, b),
        despill: (r, g, b) => [r, Math.min(g, Math.max(r, b)), b]
    },
    /** 纯洋红底：背景 R/B 远高于 G */
    magenta: {
        keyness: (r, g, b) => Math.min(r, b) - g,
        despill: (r, g, b, spill) => [r - spill, g, b - spill]
    }
}

/**
 * 键控去背：把纯色背景转为透明，并对半透明边缘去色溢
 *
 * @param {Buffer} rgba 原始 RGBA 像素
 * @param {number} width 宽
 * @param {number} height 高
 * @param {'green'|'magenta'} keyName 键控底色
 * @returns {Buffer} 处理后的 RGBA 像素
 */
function chromaKey(rgba, width, height, keyName) {
    const key = KEYS[keyName]
    if (!key) {
        throw new Error(`未知键控底色: ${keyName}（可选 green / magenta）`)
    }
    const out = Buffer.from(rgba)

    for (let i = 0; i < width * height; i++) {
        const p = i * 4
        const r = out[p]
        const g = out[p + 1]
        const b = out[p + 2]
        const keyness = key.keyness(r, g, b)

        let alpha
        if (keyness >= KEY_FULL) {
            alpha = 0
        } else if (keyness <= KEY_NONE) {
            alpha = 255
        } else {
            alpha = Math.round((255 * (KEY_FULL - keyness)) / (KEY_FULL - KEY_NONE))
        }

        // 半透明边缘去色溢，消除背景色描边
        if (alpha > 0 && alpha < 255) {
            const [nr, ng, nb] = key.despill(r, g, b, keyness)
            out[p] = Math.max(0, Math.min(255, nr))
            out[p + 1] = Math.max(0, Math.min(255, ng))
            out[p + 2] = Math.max(0, Math.min(255, nb))
        }

        out[p + 3] = alpha
    }

    return out
}

/**
 * 按 alpha 通道计算主体包围盒
 *
 * @param {Buffer} rgba 带 alpha 的像素
 * @param {number} width 宽
 * @param {number} height 高
 * @returns {{left:number,top:number,width:number,height:number}} 包围盒
 */
function alphaBounds(rgba, width, height) {
    let left = width
    let top = height
    let right = -1
    let bottom = -1

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (rgba[(y * width + x) * 4 + 3] > MIN_ALPHA) {
                if (x < left) left = x
                if (x > right) right = x
                if (y < top) top = y
                if (y > bottom) bottom = y
            }
        }
    }

    if (right < 0) {
        throw new Error('未找到主体像素，键控阈值可能不合适')
    }

    return { left, top, width: right - left + 1, height: bottom - top + 1 }
}

/**
 * 处理单个图标：键控 → 裁剪 → 归一化到统一画布
 *
 * 画布默认 160×160；横向构图（如「手机 + 电脑 + 双向箭头」）可在清单里
 * 用 canvas 指定更宽的画布，否则按长边适配会让主体高度只剩一半、展示时显著偏小。
 *
 * @param {string} srcFile 源文件绝对路径
 * @param {'green'|'magenta'} keyName 键控底色
 * @param {{width:number,height:number}} [canvas] 输出画布尺寸
 * @returns {Promise<Buffer>} 归一化后的 PNG 缓冲
 */
async function processIcon(srcFile, keyName, canvas) {
    const { data, info } = await sharp(srcFile).ensureAlpha().raw().toBuffer({
        resolveWithObject: true
    })

    const keyed = chromaKey(data, info.width, info.height, keyName)
    const bounds = alphaBounds(keyed, info.width, info.height)

    const cropped = sharp(keyed, {
        raw: { width: info.width, height: info.height, channels: 4 }
    }).extract(bounds)

    const outWidth = Math.round(canvas?.width || CANVAS)
    const outHeight = Math.round(canvas?.height || CANVAS)
    const innerWidth = Math.round(outWidth * (1 - PADDING * 2))
    const innerHeight = Math.round(outHeight * (1 - PADDING * 2))
    const scaled = await cropped
        .resize(innerWidth, innerHeight, {
            fit: 'contain',
            background: { r: 0, g: 0, b: 0, alpha: 0 }
        })
        .png()
        .toBuffer()

    return sharp({
        create: {
            width: outWidth,
            height: outHeight,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 }
        }
    })
        .composite([{ input: scaled, gravity: 'center' }])
        .png({ compressionLevel: 9 })
        .toBuffer()
}

/**
 * 生成双主题对照图：上排浅色底、下排深色底
 *
 * @param {Array<{name:string,buf:Buffer}>} icons 已处理的图标
 * @param {string} outFile 对照图输出路径
 * @returns {Promise<void>}
 */
async function buildReview(icons, outFile) {
    const cell = CANVAS + 16
    const height = cell * 2
    const light = { r: 252, g: 252, b: 251, alpha: 1 }
    const dark = { r: 42, g: 42, b: 47, alpha: 1 }

    // 单元格宽度按各图实际画布累加：宽画布图标（如 transfer 340×160）不会被下一格压掉
    const composites = []
    let cursor = 8
    for (const icon of icons) {
        const meta = await sharp(icon.buf).metadata()
        const iconWidth = meta.width || CANVAS
        composites.push({ input: icon.buf, left: cursor, top: 8 })
        composites.push({ input: icon.buf, left: cursor, top: cell + 8 })
        cursor += iconWidth + 16
    }
    const width = cursor

    const lightBand = await sharp({
        create: { width, height: cell, channels: 4, background: light }
    })
        .png()
        .toBuffer()
    const darkBand = await sharp({ create: { width, height: cell, channels: 4, background: dark } })
        .png()
        .toBuffer()

    await sharp({ create: { width, height, channels: 4, background: light } })
        .composite([
            { input: lightBand, left: 0, top: 0 },
            { input: darkBand, left: 0, top: cell },
            ...composites
        ])
        .png()
        .toFile(outFile)
}

const manifestPath = process.argv[2] ?? path.join(PROJECT_ROOT, 'scripts/icon-sets.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))

for (const [setName, set] of Object.entries(manifest)) {
    const outDir = path.join(ASSETS, setName)
    await mkdir(outDir, { recursive: true })

    const processed = []
    for (const icon of set.icons) {
        const buf = await processIcon(path.join(set.src, icon.file), icon.key, icon.canvas)
        await sharp(buf).toFile(path.join(outDir, `${icon.name}.png`))
        processed.push({ name: icon.name, buf })
    }

    const review = path.join(PROJECT_ROOT, `tmp-review-${setName}.png`)
    await buildReview(processed, review)
    console.log(`${setName}: ${processed.length} 张 → ${outDir}`)
    console.log(`  对照图: ${review}`)
}
