/**
 * 应用图标路径解析（主窗口 / 托盘共用）
 *
 * 开发环境取项目 resources/logo.png；打包后取随包资源根目录下的 logo.png
 * （由 electron-builder.yml 的 extraResources 复制，与 app.asar 同级）。
 *
 * 注意：不可基于 __dirname 反推（如 `join(__dirname, '../../resources/logo.png')`）——
 * 打包后 __dirname 位于 app.asar 内，而 resources/ 已用 `!resources/**` 排除在 asar 之外，
 * 会解析到不存在的 asar 内部路径：窗口图标静默失效、托盘创建失败导致「关闭时最小化」无反应。
 */

import { app } from 'electron'
import { join } from 'node:path'

/** 应用图标文件名（extraResources 复制到资源根目录，保持同名） */
const APP_LOGO_FILE = 'logo.png'

/**
 * 解析应用图标的绝对路径
 *
 * @returns 图标文件绝对路径（文件缺失时不抛错，由调用方判空降级）
 * @author xiangwei
 */
export function resolveAppIconPath(): string {
    return app.isPackaged
        ? join(process.resourcesPath, APP_LOGO_FILE)
        : join(app.getAppPath(), 'resources', APP_LOGO_FILE)
}
