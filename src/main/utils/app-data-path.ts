/**
 * 应用运行数据路径
 *
 * 开发环境统一使用项目根目录，打包后统一使用用户数据目录，
 * 所有运行数据（数据库、日志）统一放在 data 子目录下。
 */

import { mkdirSync } from 'node:fs'
import { app } from 'electron'
import { join } from 'path'

/** 转换产物图片资源目录名（data/images，英文目录，docx 转换时图片落盘于此） */
export const IMAGES_DIR_NAME = 'images'

/** 局域网传输落盘目录名（data/传输，手机上传的文件统一落于此） */
export const TRANSFER_DIR_NAME = '传输'

/**
 * 获取应用数据根目录
 *
 * @returns 开发环境的项目根目录或打包后的用户数据目录
 */
export function getAppDataRoot(): string {
    return app.isPackaged ? app.getPath('userData') : app.getAppPath()
}

/**
 * 获取应用运行数据目录
 *
 * 数据库、日志等运行数据统一存放在 data 子目录下，便于查看与清理。
 *
 * @returns 应用运行数据目录绝对路径
 */
export function getAppDataDir(): string {
    return join(getAppDataRoot(), 'data')
}

/**
 * 获取应用运行数据路径
 *
 * @param segments 相对于应用数据目录的路径片段
 * @returns 应用运行数据绝对路径
 */
export function getAppDataPath(...segments: string[]): string {
    return join(getAppDataDir(), ...segments)
}

/**
 * 获取转换产物图片目录（data/images，不存在时自动创建）
 *
 * 文档转换（docx → md）产生的图片统一落盘于此（英文目录、文件名唯一），
 * md 内嵌绝对路径引用；MCP（file:// 资源）与预览协议（corex-file://）均锚定该目录。
 *
 * @returns 图片目录绝对路径
 */
export function getImagesDir(): string {
    const dir = join(getAppDataDir(), IMAGES_DIR_NAME)
    mkdirSync(dir, { recursive: true })
    return dir
}

/**
 * 获取局域网传输落盘目录（data/传输，不存在时自动创建）
 *
 * 手机上传的文件统一落于此；同时也是手机端可浏览 / 下载的默认根目录，
 * 电脑把文件放进该目录即可直接被手机取走。
 *
 * @returns 传输目录绝对路径
 */
export function getTransferDir(): string {
    const dir = join(getAppDataDir(), TRANSFER_DIR_NAME)
    mkdirSync(dir, { recursive: true })
    return dir
}
