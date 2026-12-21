/**
 * 二维码生成
 *
 * 用零依赖的 qrcode-generator 生成 SVG 字符串：矢量图任意缩放不糊，
 * 渲染层直接内联展示，无需图片格式转换与额外依赖。
 */

import qrcode from 'qrcode-generator'

/** 单个模块的 SVG 内部坐标尺寸（scalable 后实际尺寸由 CSS 决定） */
const CELL_SIZE = 4

/** 静区宽度（模块数，二维码规范要求 ≥4） */
const MARGIN = 4

/**
 * 把文本渲染为二维码 SVG
 *
 * @param text 待编码文本（访问链接，含令牌）
 * @returns SVG 字符串
 */
export function renderQrSvg(text: string): string {
    // 类型号 0 = 按内容自动选择版本，纠错等级 M 兼顾容量与扫码成功率
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    return qr.createSvgTag({ cellSize: CELL_SIZE, margin: MARGIN, scalable: true })
}
