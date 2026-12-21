/**
 * 文本文件编码检测与转换
 *
 * 读取时按 BOM / 内容推断编码（UTF-8 严格校验成功即视为 UTF-8，
 * 否则按中文环境回退 GB18030）；保存时按检测到的编码原样写回
 * （含 BOM 还原），避免非 UTF-8 文件被 UTF-8 写回造成乱码损坏。
 *
 * 编码集合：utf-8 / utf-16le / utf-16be / gb18030（覆盖 GBK / GB2312）。
 */

import * as iconv from 'iconv-lite'

/** 文件文本解析结果（带编码信息，供编辑器状态栏展示与保存回写） */
export interface FileTextContent {
    /** 解码后的文本内容 */
    text: string
    /** 检测到的编码（utf-8 / utf-16le / utf-16be / gb18030） */
    encoding: string
    /** 文件是否带 BOM（保存时还原） */
    bom: boolean
}

/** UTF-16 BOM 起始字节（小端 / 大端） */
const BOM_LE = [0xff, 0xfe]
/** UTF-16BE BOM 起始字节 */
const BOM_BE = [0xfe, 0xff]
/** UTF-8 BOM 起始字节 */
const BOM_UTF8 = [0xef, 0xbb, 0xbf]

/**
 * 检测文件编码并解码为文本
 *
 * 优先级：UTF-8 BOM → UTF-16LE / UTF-16BE BOM → 无 BOM 按 UTF-8 严格解码
 * （TextDecoder fatal 模式校验）→ 失败回退 GB18030（中文常见编码）。
 *
 * @param buffer 文件原始字节
 * @returns 文本与编码信息
 */
export function decodeFileText(buffer: Buffer): FileTextContent {
    if (startsWith(buffer, BOM_UTF8)) {
        return { text: buffer.toString('utf8', 3), encoding: 'utf-8', bom: true }
    }
    if (startsWith(buffer, BOM_LE)) {
        return { text: buffer.toString('utf16le', 2), encoding: 'utf-16le', bom: true }
    }
    if (startsWith(buffer, BOM_BE)) {
        const bytes = Buffer.from(buffer.subarray(2))
        // UTF-16BE：Node 无内联解码，经 iconv 转换（与 LE 对称）
        return { text: iconv.decode(bytes, 'utf16-be'), encoding: 'utf-16be', bom: true }
    }
    try {
        // 严格校验：解码过程出现畸形序列即抛错（Buffer.toString 不校验）
        return {
            text: new TextDecoder('utf-8', { fatal: true }).decode(buffer),
            encoding: 'utf-8',
            bom: false
        }
    } catch {
        // 非 UTF-8：回退 GB18030（覆盖 GBK / GB2312 中文编码，容错解码）
        return { text: iconv.decode(buffer, 'gb18030'), encoding: 'gb18030', bom: false }
    }
}

/**
 * 按检测编码编码文本为字节（还原文件 BOM）
 *
 * 所有编码统一经 iconv（含 utf-16be 的字节序转换），BOM 按保存前的
 * 检测结果原样加回。
 *
 * @param text 文本内容
 * @param encoding 编码（utf-8 / utf-16le / utf-16be / gb18030）
 * @param bom 是否前置 BOM
 * @returns 编码后的字节
 */
export function encodeFileText(text: string, encoding: string, bom: boolean): Buffer {
    const body =
        encoding === 'utf-16be'
            ? iconv.encode(text, 'utf16-be')
            : Buffer.from(iconv.encode(text, encoding))
    if (!bom) {
        return body
    }
    if (encoding === 'utf-8') {
        return Buffer.concat([Buffer.from(BOM_UTF8), body])
    }
    if (encoding === 'utf-16le') {
        return Buffer.concat([Buffer.from(BOM_LE), body])
    }
    if (encoding === 'utf-16be') {
        return Buffer.concat([Buffer.from(BOM_BE), body])
    }
    // gb18030 无 BOM 约定：按原文标记处理（保留 body）
    return body
}

/**
 * 判断字节序列是否以指定前缀开头
 *
 * @param buffer 原始字节
 * @param prefix 前缀字节
 * @returns 是否匹配
 */
function startsWith(buffer: Buffer, prefix: number[]): boolean {
    if (buffer.length < prefix.length) {
        return false
    }
    return prefix.every((byte, index) => buffer[index] === byte)
}
