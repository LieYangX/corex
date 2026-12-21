/**
 * 插件环境信息能力（ProgramEnvApi）
 *
 * 只读恒挂载：程序版本 / 平台 / 架构 / 开发模式 / 关键路径。
 */

import type { ProgramEnvApi } from './types'

/** 环境信息依赖 */
export interface EnvApiDeps {
    /** 程序版本 */
    appVersion: string
    /** 平台 */
    platform: string
    /** CPU 架构 */
    arch: string
    /** 是否开发模式 */
    isDev: boolean
    /** 程序数据目录 */
    appDataPath: string
    /** 用户数据目录 */
    userDataPath: string
    /** 文件管理根目录 */
    fileRoot: string
}

/**
 * 创建环境信息能力（启动时快照，运行期不变）
 *
 * @param deps 环境信息
 * @returns 环境信息能力
 */
export function createEnvApi(deps: EnvApiDeps): ProgramEnvApi {
    return {
        appVersion: deps.appVersion,
        platform: deps.platform,
        arch: deps.arch,
        isDev: deps.isDev,
        paths: {
            appData: deps.appDataPath,
            userData: deps.userDataPath,
            fileRoot: deps.fileRoot
        }
    }
}
