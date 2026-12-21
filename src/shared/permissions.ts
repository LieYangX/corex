/**
 * 插件权限元数据（主 / 渲染共享）
 *
 * 权限清单是插件导入确认弹窗与插件列表展示的唯一事实源：
 * 主进程按此校验声明合法性并门控能力挂载，渲染层按此渲染权限中文标签与风险等级。
 */

import type { PermissionInfo, PluginPermission } from './types'

/** 全部权限标识，用于注册期静态校验 */
export const PERMISSION_KEYS: PluginPermission[] = [
    'fs:read',
    'fs:write',
    'fs:delete',
    'http',
    'db:read',
    'db:write',
    'config',
    'storage',
    'dialog',
    'clipboard',
    'process',
    'system'
]

/** 全部权限说明（导入确认弹窗 / 插件列表展示共用） */
export const PERMISSION_LIST: PermissionInfo[] = [
    {
        id: 'fs:read',
        label: '读取文件',
        risk: 'low',
        description: '读取应用数据目录内的文件与目录信息'
    },
    {
        id: 'fs:write',
        label: '写入文件',
        risk: 'medium',
        description: '在应用数据目录内创建、修改、移动文件或目录'
    },
    {
        id: 'fs:delete',
        label: '删除文件',
        risk: 'high',
        description: '删除应用数据目录内的文件或目录'
    },
    {
        id: 'http',
        label: '网络请求',
        risk: 'high',
        description: '向外部服务发起 HTTP / HTTPS 请求'
    },
    {
        id: 'db:read',
        label: '读取数据库',
        risk: 'medium',
        description: '查询程序业务数据库（只读 SELECT，参数化必填）'
    },
    {
        id: 'db:write',
        label: '写入数据库',
        risk: 'high',
        description: '修改程序业务数据库（单条 INSERT / UPDATE / DELETE，禁 DDL）'
    },
    {
        id: 'config',
        label: '读写程序设置',
        risk: 'medium',
        description: '读取与修改程序设置项（白名单键）'
    },
    {
        id: 'storage',
        label: '插件私有存储',
        risk: 'low',
        description: '读写本插件自己的键值存储（按插件隔离，容量受限）'
    },
    {
        id: 'dialog',
        label: '系统文件对话框',
        risk: 'low',
        description: '弹出系统文件 / 目录选择框与保存框，取得用户选择的路径'
    },
    {
        id: 'clipboard',
        label: '系统剪贴板',
        risk: 'medium',
        description: '读取与写入系统剪贴板内容'
    },
    {
        id: 'process',
        label: '执行子进程',
        risk: 'high',
        description: '执行系统命令或外部程序（git / node 等）'
    },
    {
        id: 'system',
        label: '系统操作',
        risk: 'high',
        description: '打开系统文件管理器、访问程序系统级信息等'
    }
]

/**
 * 查询权限详情
 *
 * @param id 权限标识
 * @returns 权限说明（未知权限返回 undefined）
 */
export function permissionInfoOf(id: PluginPermission): PermissionInfo | undefined {
    return PERMISSION_LIST.find((item) => item.id === id)
}
