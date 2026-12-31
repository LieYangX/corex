/**
 * 后端接口定义与注册
 *
 * 所有接口在此一次性定义，IPC 与 HTTP 双传输共用，
 * 新增接口只需在下方 addApi() 登记一处。
 */

import { ipcMain, dialog, app, shell } from 'electron'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { saveClipboardImage } from '../services/clipboard-image'
import { shareMarkdown } from '../services/markdown-share'
import type {
    AppVersions,
    BrowserModelTestInput,
    BrowserSettings,
    FileTextContent,
    KbGrepOptions,
    MemorySettingsPatch,
    MemoryType,
    PluginBridgeDTO,
    PluginImportConfirmDTO,
    PluginInvokeDTO,
    PluginPermission,
    ReportErrorDTO,
    ResolvePluginOptionsDTO,
    TaskStatus,
    TodoStatus,
    TransferDirection,
    TransferMessageKind
} from '@shared/types'
import {
    addNodeSchema,
    bindPluginSchema,
    browserModelInstallSchema,
    browserUpdateSettingsSchema,
    createFlowSchema,
    createTaskSchema,
    createTodoSchema,
    fileCreateSchema,
    fileMoveSchema,
    fileOpenSchema,
    filePasteSchema,
    fileRenameSchema,
    addLaunchProgramSchema,
    fileSaveAsSchema,
    fileSaveImageSchema,
    fileShareMarkdownSchema,
    fileWriteSchema,
    gitCommitSchema,
    launchProgramSchema,
    removeLaunchProgramSchema,
    gitRollbackSchema,
    moveNodeSchema,
    moveTaskSchema,
    pluginImportConfirmSchema,
    publishFlowSchema,
    reportErrorSchema,
    rollbackSchema,
    setEditorFontSizeSchema,
    setEditorPairsSchema,
    setEnabledSchema,
    setFileRootSchema,
    setFontFamilySchema,
    setKbIdleUnloadSchema,
    setVersionControlSchema,
    startRunSchema,
    updateBindingSchema,
    updateFlowSchema,
    updateNodeSchema,
    updateTaskSchema,
    updateTodoSchema,
    kbClearSchema,
    kbClickSchema,
    kbConvertSchema,
    kbFeedbackSchema,
    kbGrepSchema,
    kbUnskipSchema,
    kbVectorizeSchema,
    memAddSchema,
    memRemoveSchema,
    memSettingsSchema,
    memUpdateSchema,
    transferAddressSchema,
    transferContentSchema,
    validateId
} from '@shared/validate'
import { memoryService, type AddMemoryInput, type UpdateMemoryInput } from '../memory'
import { getMcpInfo, setMcpEnabled } from '../mcp'
import {
    addNode,
    bindPlugin,
    createFlow,
    deleteFlow,
    deleteNode,
    getFlowDetail,
    getVersion,
    listFlows,
    listVersions,
    moveNode,
    publishFlow,
    rollbackVersion,
    unbindPlugin,
    updateBinding,
    updateFlow,
    updateNode
} from '../services/flow.service'
import { deleteRun, getRunDetail, listRuns, startRun, stopRun } from '../services/flow-run.service'
import {
    buildFlowExport,
    importFlowFromExport,
    parseFlowExport
} from '../services/flow-transfer.service'
import {
    cancelTask,
    createTask,
    deleteTask,
    getHomeStats,
    getTaskDetail,
    listTaskWorkdirs,
    listTasks,
    moveTask,
    updateTask,
    upgradeTaskVersion
} from '../services/task.service'
import { pluginManager } from '../plugins/plugin-manager'
import { openPluginWindow, closePluginWindow } from '../windows/plugin-window'
import { pluginTypeRegistry } from '../plugins/type-registry'
import {
    checkConflicts,
    createEntry,
    createTempFile,
    deleteMany,
    listDirectory,
    moveMany,
    openWithSystem,
    pasteEntries,
    probeFile,
    readFilesFromClipboard,
    readTextFile,
    renamePath,
    saveTextAs,
    searchFiles,
    trashMany,
    writeFilesToClipboard,
    writeTextFile
} from '../services/file.service'
import {
    createTodo,
    deleteTodo,
    getTodoStats,
    listTodos,
    updateTodo
} from '../services/todo.service'
import {
    cleanOrphanedKb,
    clearKb,
    getKbOverview,
    getKbStats,
    invalidateKbScanCache,
    rebuildKb,
    scanKb,
    searchKb,
    similarFiles,
    vectorizeFiles
} from '../services/kb.service'
import { listSkippedFiles, unskipFiles } from '../services/kb-skip.service'
import { grepKbFiles } from '../services/kb-grep.service'
import { convertDocs, listDocLinks, scanDocsPage } from '../services/doc-convert.service'
import {
    getBrowserSettings,
    getFileRoot,
    getSettings,
    resetFileRoot,
    setAutoSave,
    setEditorFontSize,
    setEditorPairs,
    setFileRoot,
    setFontFamily,
    setKbAutoMaintain as persistKbAutoMaintain,
    setBrowserSettings,
    setKbIdleUnload,
    setKbRetrievalConfig,
    setMemorySettings,
    setMotionEnabled,
    setOpenAtLogin,
    setShowHiddenFiles,
    setWrapFileTabs,
    setSmartRetrieval,
    setVersionControl
} from '../services/settings.service'
import { listSystemFonts } from '../services/font.service'
import * as kbModelInstallService from '../rag/model-install.service'
import {
    getLayaModelStatus,
    installLayaModel,
    removeLayaModel,
    testLayaModel
} from '../laya/laya.service'
import { getLayaApiInfo, setLayaApiEnabled } from '../laya/api-server'
import { setMemoryAutoMaintain } from '../services/memory-maintain.service'
import { listServicePorts } from '../services/service-ports'
import { getLocalModelRuntimeStatuses } from '../services/local-model-runtime.service'
import {
    addLaunchProgram,
    listLaunchPrograms,
    removeLaunchProgram
} from '../services/launch-program.service'
import {
    addTransferFiles,
    clearTransferMessages,
    getTransferQrcode,
    getTransferSettingsSnapshot,
    getTransferStatus,
    listTransferDevices,
    listTransferFiles,
    listTransferMessages,
    openTransferDir,
    openTransferFile,
    pickTransferFiles,
    pushClipboardToMobile,
    readPcClipboard,
    removeTransferDevice,
    removeTransferFile,
    removeTransferMessage,
    rotateTransferAccessToken,
    sendTransferMessage,
    setTransferAddress,
    startTransfer,
    stopTransfer,
    updateTransferDevice,
    updateTransferSettings,
    writePcClipboard
} from '../transfer'
import { incrementClick, recordFeedback } from '../rag/feedback'
import type { KbRetrievalConfig } from '@shared/types'
import { publish as publishKbProgress } from '../services/kb-maintain.service'
import { setKbAutoMaintain as switchKbAutoMaintain } from '../services/kb-maintain.service'
import { startFileWatcher } from '../services/file-watcher'
import {
    commitChanges as commitGitChanges,
    getBranchName as getGitBranchName,
    getGitStatus,
    listVersions as listGitVersions,
    rollbackTo as rollbackGitTo
} from '../services/git.service'
import { logger } from '../utils/logger'
import { defineApi, getApiRegistry, normalizeRequestBody, type ApiDefinition } from './registry'

/** 应用版本信息 */
function getAppVersions(): AppVersions {
    return {
        appVersion: app.getVersion(),
        electron: process.versions.electron ?? '',
        chrome: process.versions.chrome ?? '',
        node: process.versions.node
    }
}

/**
 * 弹出系统对话框选择可执行程序（首页「一键打开程序」添加用）
 *
 * @returns 选中的程序路径（用户取消返回 null）
 */
async function chooseExecutable(): Promise<string | null> {
    const result = await dialog.showOpenDialog({
        title: '选择程序',
        properties: ['openFile'],
        filters: [
            { name: '程序', extensions: ['exe', 'cmd', 'bat', 'lnk'] },
            { name: '全部文件', extensions: ['*'] }
        ]
    })
    if (result.canceled || result.filePaths.length === 0) {
        return null
    }
    return result.filePaths[0]
}

/**
 * 启动选定程序（首页「一键打开程序」打开用）
 *
 * 经 shell.openPath 执行，路径不限文件管理根目录（用户显式添加授权语义）。
 *
 * @param path 程序绝对路径
 * @returns 是否启动成功（失败时附带原因）
 */
async function launchProgram(path: string): Promise<{ ok: boolean; error?: string }> {
    const errorMessage = await shell.openPath(path)
    if (errorMessage) {
        return { ok: false, error: errorMessage }
    }
    return { ok: true }
}

/**
 * 取路径末段作为快捷启动展示名称（无 .lnk 后缀）
 *
 * @param path 程序绝对路径
 * @returns 展示名称
 */
function programBaseName(path: string): string {
    const trimmed = path.trim().replace(/[\\/]+$/, '')
    return (
        trimmed
            .split(/[\\/]/)
            .pop()
            ?.replace(/\.lnk$/i, '') ?? trimmed
    )
}

/** 开始菜单快捷方式目录（全部用户 / 当前用户） */
const START_MENU_DIRS = [
    join(process.env.ProgramData ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs')
]

/** 递归扫描深度上限（开始菜单目录极少超过 5 层） */
const MAX_PROGRAM_SCAN_DEPTH = 5

/**
 * 列出系统已安装程序（开始菜单快捷方式扫描）
 *
 * 递归扫描全部用户与当前用户的开始菜单 Programs 目录下的 .lnk 快捷方式，
 * 按名称去重并升序返回（覆盖绝大多数安装的 GUI 程序，打开经 launchProgram）。
 *
 * @returns 已安装程序列表（按名称升序）
 */
function listInstalledPrograms(): Array<{ name: string; path: string }> {
    const programs = new Map<string, string>()
    for (const dir of START_MENU_DIRS) {
        scanShortcuts(dir, 0, programs)
    }
    return Array.from(programs.entries())
        .map(([name, path]) => ({ name, path }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * 递归扫描目录下的 .lnk 快捷方式（扩展名不区分大小写）
 *
 * @param dir 当前目录
 * @param depth 当前深度
 * @param out 名称 → 路径收集表（第一处命中优先，全量用户目录优先于当前用户）
 */
function scanShortcuts(dir: string, depth: number, out: Map<string, string>): void {
    if (depth > MAX_PROGRAM_SCAN_DEPTH) return
    let entries
    try {
        entries = readdirSync(dir, { withFileTypes: true })
    } catch {
        // 目录不存在 / 无权限：跳过（如非 Windows 平台）
        return
    }
    for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
            scanShortcuts(full, depth + 1, out)
        } else if (entry.isFile() && /\.lnk$/i.test(entry.name)) {
            const name = entry.name.slice(0, -4)
            if (name && !out.has(name)) {
                out.set(name, full)
            }
        }
    }
}

defineApi({
    channel: IPC_CHANNELS.app.chooseExecutable,
    httpMethod: 'GET',
    httpPath: '/api/app/choose-executable',
    handler: () => chooseExecutable()
})

defineApi({
    channel: IPC_CHANNELS.app.chooseAttachment,
    httpMethod: 'POST',
    httpPath: '/api/app/choose-attachment',
    handler: async () => {
        // T19：附件文件选择（返回路径由后端读取 / 校验，不直接暴露任意文件）
        const result = await dialog.showOpenDialog({
            title: '选择附件',
            properties: ['openFile'],
            filters: [
                {
                    name: '文本 / 图片',
                    extensions: [
                        'txt',
                        'md',
                        'json',
                        'log',
                        'csv',
                        'png',
                        'jpg',
                        'jpeg',
                        'gif',
                        'webp'
                    ]
                },
                { name: '全部文件', extensions: ['*'] }
            ]
        })
        if (result.canceled || !result.filePaths.length) {
            return { canceled: true, filePath: null }
        }
        return { canceled: false, filePath: result.filePaths[0] }
    }
})

defineApi({
    channel: IPC_CHANNELS.app.chooseDirectory,
    httpMethod: 'POST',
    httpPath: '/api/app/choose-directory',
    handler: async () => {
        // 目录选择（会话工作目录等用途；路径由后端返回，渲染层不接触文件系统）
        const result = await dialog.showOpenDialog({
            title: '选择工作目录',
            properties: ['openDirectory', 'createDirectory']
        })
        if (result.canceled || !result.filePaths.length) {
            return { canceled: true, path: null }
        }
        return { canceled: false, path: result.filePaths[0] }
    }
})

defineApi({
    channel: IPC_CHANNELS.app.getClipboardFiles,
    httpMethod: 'POST',
    httpPath: '/api/app/clipboard-files',
    handler: async () => {
        // 系统剪贴板文件路径列表（外部程序可粘贴的资源路径）
        return readFilesFromClipboard()
    }
})

defineApi({
    channel: IPC_CHANNELS.app.launchProgram,
    httpMethod: 'POST',
    httpPath: '/api/app/launch-program',
    schema: launchProgramSchema,
    handler: (request) => launchProgram((request.body as { path: string }).path)
})

defineApi({
    channel: IPC_CHANNELS.app.listInstalledPrograms,
    httpMethod: 'GET',
    httpPath: '/api/app/list-installed-programs',
    handler: () => listInstalledPrograms()
})

defineApi({
    channel: IPC_CHANNELS.app.listLaunchPrograms,
    httpMethod: 'GET',
    httpPath: '/api/app/list-launch-programs',
    handler: () => listLaunchPrograms()
})

defineApi({
    channel: IPC_CHANNELS.app.addLaunchProgram,
    httpMethod: 'POST',
    httpPath: '/api/app/add-launch-program',
    schema: addLaunchProgramSchema,
    handler: (request) => {
        const body = request.body as { name?: string; path: string }
        return addLaunchProgram(body.name?.trim() || programBaseName(body.path), body.path)
    }
})

defineApi({
    channel: IPC_CHANNELS.app.removeLaunchProgram,
    httpMethod: 'POST',
    httpPath: '/api/app/remove-launch-program',
    schema: removeLaunchProgramSchema,
    handler: (request) => removeLaunchProgram((request.body as { id: number }).id)
})

// 本地服务端口状态（首页「本地服务端口」卡片）
defineApi({
    channel: IPC_CHANNELS.app.serverStatus,
    httpMethod: 'GET',
    httpPath: '/api/app/server-status',
    handler: () => listServicePorts()
})

// 本地模型运行状态（首页「本地模型」卡片：是否加载 + 实际占用内存）
defineApi({
    channel: IPC_CHANNELS.app.localModelRuntime,
    httpMethod: 'GET',
    httpPath: '/api/app/local-model-runtime',
    handler: () => getLocalModelRuntimeStatuses()
})

/**
 * 记录渲染进程上报的异常
 *
 * @param dto 上报数据
 */
function logRenderError(dto: ReportErrorDTO): void {
    const message = `[渲染进程:${dto.source}] ${dto.message}`
    switch (dto.level) {
        case 'warn':
            logger.warn(message, dto.stack ?? '')
            break
        case 'info':
        case 'debug':
            logger.info(message, dto.stack ?? '')
            break
        default:
            logger.error(message, dto.stack ?? '')
            break
    }
}

/**
 * 把可能为空的字符串状态归一化为合法任务状态
 *
 * @param value 待归一化的状态字符串（HTTP query / IPC 参数）
 * @returns 合法状态或 undefined
 */
function normalizeTaskStatus(value: string | undefined): TaskStatus | undefined {
    if (!value) {
        return undefined
    }
    const valid: TaskStatus[] = ['pending', 'running', 'completed', 'cancelled']
    return (valid as string[]).includes(value) ? (value as TaskStatus) : undefined
}

/**
 * 解析可选正整数 ID（查询参数，非法或缺失时返回 undefined，不阻断查询）
 *
 * @param value 原始字符串值
 * @returns 正整数 ID 或 undefined
 */
function parseOptionalId(value: string | undefined): number | undefined {
    if (!value) {
        return undefined
    }
    const id = Number(value)
    return Number.isInteger(id) && id > 0 ? id : undefined
}

/**
 * 解析可选记忆类型参数（查询参数，非法 / 缺失返回 undefined）
 *
 * @param value 原始字符串值
 * @returns 记忆类型或 undefined
 */
function parseOptionalMemoryType(value: string | undefined): MemoryType | undefined {
    const VALID = new Set<MemoryType>([
        'fact',
        'preference',
        'knowledge',
        'task_state',
        'episode',
        'reminder'
    ])
    return value && VALID.has(value as MemoryType) ? (value as MemoryType) : undefined
}

/**
 * 解析可选布尔参数（查询参数，缺失返回 undefined 跟随配置；'0' / 'false' 为 false）
 *
 * @param value 原始字符串值
 * @returns 布尔值或 undefined
 */
function parseOptionalBoolean(value: string | undefined): boolean | undefined {
    if (value === undefined) {
        return undefined
    }
    return value !== '0' && value !== 'false'
}

/**
 * 归一化待办状态查询参数（非法值返回 undefined，不阻断查询）
 *
 * @param value 原始字符串值
 * @returns 合法状态或 undefined
 */
function normalizeTodoStatus(value: string | undefined): TodoStatus | undefined {
    if (!value) {
        return undefined
    }
    const valid: TodoStatus[] = ['pending', 'done']
    return (valid as string[]).includes(value) ? (value as TodoStatus) : undefined
}

/**
 * 归一化传输消息类型查询参数（非法值返回 undefined，不阻断查询）
 *
 * @param value 原始字符串值
 * @returns 合法类型或 undefined
 */
function normalizeTransferKind(value: string | undefined): TransferMessageKind | undefined {
    if (!value) {
        return undefined
    }
    return value === 'text' || value === 'clipboard' ? value : undefined
}

/**
 * 归一化传输方向查询参数（非法值返回 undefined = 全部方向）
 *
 * @param value 原始字符串值
 * @returns 合法方向或 undefined
 */
function normalizeTransferDirection(value: string | undefined): TransferDirection | undefined {
    if (!value) {
        return undefined
    }
    return value === 'mobile2pc' || value === 'pc2mobile' ? value : undefined
}

/**
 * 把文件名中的非法字符替换为下划线（Windows 不允许 \ / : * ? " < > |）
 *
 * @param name 原始名称
 * @returns 安全的文件名
 */
function safeFileName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'flow'
}

/**
 * 导出流程：弹系统保存对话框，把完整定义写入 .flow 文件
 *
 * @param flowId 流程 ID
 * @returns 保存路径（用户取消返回 null）
 */
async function exportFlowFile(flowId: number): Promise<string | null> {
    const data = buildFlowExport(flowId)
    const result = await dialog.showSaveDialog({
        title: '导出流程',
        defaultPath: `${safeFileName(data.flow.name)}.flow`,
        filters: [{ name: 'CoreX 流程文件', extensions: ['flow'] }]
    })
    if (result.canceled || !result.filePath) {
        return null
    }
    writeFileSync(result.filePath, JSON.stringify(data, null, 2), 'utf-8')
    return result.filePath
}

/**
 * 导入流程：弹系统打开对话框，读取 .flow 文件并完整重建
 *
 * @returns 新建流程概要（用户取消返回 null）
 */
async function importFlowFile(): Promise<unknown> {
    const result = await dialog.showOpenDialog({
        title: '导入流程',
        properties: ['openFile'],
        filters: [{ name: 'CoreX 流程文件', extensions: ['flow'] }]
    })
    const filePath = result.filePaths[0]
    if (result.canceled || !filePath) {
        return null
    }
    const raw = readFileSync(filePath, 'utf-8')
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        throw new Error('文件不是有效的 JSON')
    }
    return importFlowFromExport(parseFlowExport(parsed))
}

// ---------------------------------------------------------------------------
// 接口登记区：新增接口只在此添加一行 defineApi(...)
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.app.getVersions,
    httpMethod: 'GET',
    httpPath: '/api/app/versions',
    handler: () => getAppVersions()
})

defineApi({
    channel: IPC_CHANNELS.app.reportError,
    httpMethod: 'POST',
    httpPath: '/api/app/report-error',
    schema: reportErrorSchema,
    handler: (request) => {
        logRenderError(request.body as ReportErrorDTO)
    }
})

// ---------------------------------------------------------------------------
// 流程引擎：定义 / 版本 / 运行 / 插件
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.flow.list,
    httpMethod: 'GET',
    httpPath: '/api/flow/list',
    handler: () => listFlows()
})

defineApi({
    channel: IPC_CHANNELS.flow.create,
    httpMethod: 'POST',
    httpPath: '/api/flow/create',
    schema: createFlowSchema,
    handler: (request) => createFlow(request.body as Parameters<typeof createFlow>[0])
})

defineApi({
    channel: IPC_CHANNELS.flow.update,
    httpMethod: 'PUT',
    httpPath: '/api/flow/update/:id',
    schema: updateFlowSchema,
    handler: (request) =>
        updateFlow(validateId(request.params.id), request.body as Parameters<typeof updateFlow>[1])
})

defineApi({
    channel: IPC_CHANNELS.flow.delete,
    httpMethod: 'DELETE',
    httpPath: '/api/flow/delete/:id',
    handler: (request) => {
        return deleteFlow(validateId(request.params.id))
    }
})

defineApi({
    channel: IPC_CHANNELS.flow.get,
    httpMethod: 'GET',
    httpPath: '/api/flow/get/:id',
    handler: (request) => getFlowDetail(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.flow.nodeAdd,
    httpMethod: 'POST',
    httpPath: '/api/flow/node/add',
    schema: addNodeSchema,
    handler: (request) => addNode(request.body as Parameters<typeof addNode>[0])
})

defineApi({
    channel: IPC_CHANNELS.flow.nodeUpdate,
    httpMethod: 'PUT',
    httpPath: '/api/flow/node/update/:id',
    schema: updateNodeSchema,
    handler: (request) =>
        updateNode(validateId(request.params.id), request.body as Parameters<typeof updateNode>[1])
})

defineApi({
    channel: IPC_CHANNELS.flow.nodeDelete,
    httpMethod: 'DELETE',
    httpPath: '/api/flow/node/delete/:id',
    handler: (request) => {
        return deleteNode(validateId(request.params.id))
    }
})

defineApi({
    channel: IPC_CHANNELS.flow.nodeMove,
    httpMethod: 'PUT',
    httpPath: '/api/flow/node/move/:id',
    schema: moveNodeSchema,
    handler: (request) => {
        return moveNode(
            validateId(request.params.id),
            request.body as Parameters<typeof moveNode>[1]
        )
    }
})

defineApi({
    channel: IPC_CHANNELS.flow.bindPlugin,
    httpMethod: 'POST',
    httpPath: '/api/flow/event/bind',
    schema: bindPluginSchema,
    handler: (request) => bindPlugin(request.body as Parameters<typeof bindPlugin>[0])
})

defineApi({
    channel: IPC_CHANNELS.flow.unbindPlugin,
    httpMethod: 'DELETE',
    httpPath: '/api/flow/event/unbind/:id',
    handler: (request) => {
        return unbindPlugin(validateId(request.params.id))
    }
})

defineApi({
    channel: IPC_CHANNELS.flow.updateBinding,
    httpMethod: 'PUT',
    httpPath: '/api/flow/event/binding/:id',
    schema: updateBindingSchema,
    handler: (request) =>
        updateBinding(
            validateId(request.params.id),
            request.body as Parameters<typeof updateBinding>[1]
        )
})

defineApi({
    channel: IPC_CHANNELS.flow.publish,
    httpMethod: 'POST',
    httpPath: '/api/flow/publish/:id',
    schema: publishFlowSchema,
    handler: (request) => publishFlow(validateId(request.params.id), request.body ?? {})
})

defineApi({
    channel: IPC_CHANNELS.flow.versionList,
    httpMethod: 'GET',
    httpPath: '/api/flow/version/list/:flowId',
    handler: (request) => listVersions(validateId(request.params.flowId))
})

defineApi({
    channel: IPC_CHANNELS.flow.versionGet,
    httpMethod: 'GET',
    httpPath: '/api/flow/version/get/:id',
    handler: (request) => getVersion(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.flow.versionRollback,
    httpMethod: 'POST',
    httpPath: '/api/flow/version/rollback/:flowId',
    schema: rollbackSchema,
    handler: (request) =>
        rollbackVersion(
            validateId(request.params.flowId),
            request.body as Parameters<typeof rollbackVersion>[1]
        )
})

defineApi({
    channel: IPC_CHANNELS.flow.runStart,
    httpMethod: 'POST',
    httpPath: '/api/flow/run/start',
    schema: startRunSchema,
    handler: (request) => startRun(request.body as Parameters<typeof startRun>[0])
})

defineApi({
    channel: IPC_CHANNELS.flow.runStop,
    httpMethod: 'POST',
    httpPath: '/api/flow/run/stop/:id',
    handler: (request) => {
        stopRun(validateId(request.params.id))
    }
})

defineApi({
    channel: IPC_CHANNELS.flow.runDelete,
    httpMethod: 'DELETE',
    httpPath: '/api/flow/run/delete/:id',
    handler: (request) => deleteRun(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.flow.runList,
    httpMethod: 'GET',
    httpPath: '/api/flow/run/list',
    handler: () => listRuns()
})

defineApi({
    channel: IPC_CHANNELS.flow.runGet,
    httpMethod: 'GET',
    httpPath: '/api/flow/run/get/:id',
    handler: (request) => getRunDetail(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.flow.export,
    httpMethod: 'POST',
    httpPath: '/api/flow/export/:id',
    handler: (request) => exportFlowFile(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.flow.import,
    httpMethod: 'POST',
    httpPath: '/api/flow/import',
    handler: () => importFlowFile()
})

// ---------------------------------------------------------------------------
// 任务系统（工作台）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.task.create,
    httpMethod: 'POST',
    httpPath: '/api/task/create',
    schema: createTaskSchema,
    handler: (request) => createTask(request.body as Parameters<typeof createTask>[0])
})

defineApi({
    channel: IPC_CHANNELS.task.update,
    httpMethod: 'PUT',
    httpPath: '/api/task/update/:id',
    schema: updateTaskSchema,
    handler: (request) =>
        updateTask(validateId(request.params.id), request.body as Parameters<typeof updateTask>[1])
})

defineApi({
    channel: IPC_CHANNELS.task.delete,
    httpMethod: 'DELETE',
    httpPath: '/api/task/delete/:id',
    handler: (request) => {
        // removeWorkdir 走查询参数（DELETE 无 body），'1' 表示删除任务工作目录
        return deleteTask(validateId(request.params.id), {
            removeWorkdir: request.params.removeWorkdir === '1'
        })
    }
})

defineApi({
    channel: IPC_CHANNELS.task.upgrade,
    httpMethod: 'POST',
    httpPath: '/api/task/upgrade/:id',
    handler: (request) => upgradeTaskVersion(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.task.cancel,
    httpMethod: 'POST',
    httpPath: '/api/task/cancel/:id',
    handler: (request) =>
        cancelTask(validateId(request.params.id), {
            removeWorkdir: request.params.removeWorkdir === '1'
        })
})

defineApi({
    channel: IPC_CHANNELS.task.list,
    httpMethod: 'GET',
    httpPath: '/api/task/list',
    handler: (request) =>
        listTasks({
            status: normalizeTaskStatus(request.params.status),
            keyword: request.params.keyword || undefined,
            flowId: parseOptionalId(request.params.flowId)
        })
})

defineApi({
    channel: IPC_CHANNELS.task.get,
    httpMethod: 'GET',
    httpPath: '/api/task/get/:id',
    handler: (request) => getTaskDetail(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.task.move,
    httpMethod: 'POST',
    httpPath: '/api/task/move/:id',
    schema: moveTaskSchema,
    handler: (request) =>
        moveTask(validateId(request.params.id), request.body as Parameters<typeof moveTask>[1])
})

defineApi({
    channel: IPC_CHANNELS.task.stats,
    httpMethod: 'GET',
    httpPath: '/api/task/stats',
    handler: () => getHomeStats()
})

defineApi({
    channel: IPC_CHANNELS.task.workdirs,
    httpMethod: 'GET',
    httpPath: '/api/task/workdirs',
    handler: () => listTaskWorkdirs()
})

// ---------------------------------------------------------------------------
// 待办：独立轻量个人清单（增删改 / 完成勾选 / 列表与统计）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.todo.create,
    httpMethod: 'POST',
    httpPath: '/api/todo/create',
    schema: createTodoSchema,
    handler: (request) => createTodo(request.body as Parameters<typeof createTodo>[0])
})

defineApi({
    channel: IPC_CHANNELS.todo.update,
    httpMethod: 'PUT',
    httpPath: '/api/todo/update/:id',
    schema: updateTodoSchema,
    handler: (request) =>
        updateTodo(validateId(request.params.id), request.body as Parameters<typeof updateTodo>[1])
})

defineApi({
    channel: IPC_CHANNELS.todo.delete,
    httpMethod: 'DELETE',
    httpPath: '/api/todo/delete/:id',
    handler: (request) => deleteTodo(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.todo.list,
    httpMethod: 'GET',
    httpPath: '/api/todo/list',
    handler: (request) =>
        listTodos({
            status: normalizeTodoStatus(request.params.status),
            keyword: request.params.keyword || undefined
        })
})

defineApi({
    channel: IPC_CHANNELS.todo.stats,
    httpMethod: 'GET',
    httpPath: '/api/todo/stats',
    handler: () => getTodoStats()
})

defineApi({
    channel: IPC_CHANNELS.plugin.list,
    httpMethod: 'GET',
    httpPath: '/api/plugin/list',
    handler: () => pluginManager.list()
})

defineApi({
    channel: IPC_CHANNELS.plugin.types,
    httpMethod: 'GET',
    httpPath: '/api/plugin/types',
    handler: () => pluginTypeRegistry.list()
})

defineApi({
    channel: IPC_CHANNELS.plugin.resolveOptions,
    httpMethod: 'POST',
    httpPath: '/api/plugin/resolve-options',
    handler: async (request) => {
        // 动态选项：调用程序业务接口取数据，按 valueKey / labelKey 提取选项列表
        const body = request.body as ResolvePluginOptionsDTO
        const def = getApiRegistry().find((item) => item.channel === body.channel)
        if (!def) {
            throw new Error(`程序接口不存在：${body.channel}`)
        }
        const result = await Promise.resolve(def.handler({ params: {}, body: {} }))
        const items = extractOptionItems(result)
        return items.map((item) => ({
            value: String(item[body.valueKey]),
            label: String(item[body.labelKey] ?? item[body.valueKey])
        }))
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.invoke,
    httpMethod: 'POST',
    httpPath: '/api/plugin/invoke',
    schema: {
        key: { type: 'string', required: true, maxLength: 128 },
        action: { type: 'string', required: true, maxLength: 64 }
    },
    handler: (request) => {
        // 内嵌插件页面动作：payload 由页面自行约定，这里只透传
        const body = request.body as PluginInvokeDTO
        return pluginManager.invokePage(body.key, {
            action: body.action,
            payload: body.payload ?? {}
        })
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.power,
    httpMethod: 'POST',
    httpPath: '/api/plugin/power',
    schema: {
        key: { type: 'string', required: true, maxLength: 128 },
        on: { type: 'boolean', required: true }
    },
    handler: (request) => {
        // 内嵌插件启停：开启时检查依赖并拉起服务，关闭时停止服务与隧道
        const body = request.body as { key: string; on: boolean }
        return pluginManager.setPower(body.key, body.on)
    }
})

/**
 * 从接口返回数据中提取选项条目数组
 * 兼容：数组本身 / { list: [] } / { items: [] } / { data: [...] } / { data: { list: [...] } }
 *
 * @param result 接口返回
 * @returns 条目数组
 */
function extractOptionItems(result: unknown): Array<Record<string, unknown>> {
    if (Array.isArray(result)) {
        return result.filter((item) => typeof item === 'object' && item !== null) as Array<
            Record<string, unknown>
        >
    }
    if (typeof result !== 'object' || result === null) {
        return []
    }
    const record = result as Record<string, unknown>
    for (const key of ['list', 'items', 'data']) {
        const value = record[key]
        if (Array.isArray(value)) {
            return value.filter((item) => typeof item === 'object' && item !== null) as Array<
                Record<string, unknown>
            >
        }
        if (
            typeof value === 'object' &&
            value !== null &&
            Array.isArray((value as Record<string, unknown>).list)
        ) {
            return (value as Record<string, unknown>).list as Array<Record<string, unknown>>
        }
    }
    return []
}

defineApi({
    channel: IPC_CHANNELS.plugin.enable,
    httpMethod: 'POST',
    httpPath: '/api/plugin/enable/:key',
    handler: (request) => pluginManager.enable(request.params.key)
})

defineApi({
    channel: IPC_CHANNELS.plugin.disable,
    httpMethod: 'POST',
    httpPath: '/api/plugin/disable/:key',
    handler: (request) => {
        // 禁用后独立窗口不应继续运行旧代码，先关闭窗口再落停用状态
        closePluginWindow(request.params.key)
        return pluginManager.disable(request.params.key)
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.reload,
    httpMethod: 'POST',
    httpPath: '/api/plugin/reload/:key',
    handler: (request) => {
        // 重载会替换插件实例，独立窗口内的旧页面随之失效，关闭后重新打开即可
        closePluginWindow(request.params.key)
        return pluginManager.reload(request.params.key)
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.pageOpen,
    httpMethod: 'POST',
    httpPath: '/api/plugin/page-open/:key',
    handler: (request) => pluginManager.preparePage(request.params.key)
})

defineApi({
    channel: IPC_CHANNELS.plugin.pageClose,
    httpMethod: 'POST',
    httpPath: '/api/plugin/page-close/:key',
    handler: (request) => pluginManager.releasePage(request.params.key)
})

defineApi({
    channel: IPC_CHANNELS.plugin.openWindow,
    httpMethod: 'POST',
    httpPath: '/api/plugin/open-window/:key',
    handler: (request) => openPluginWindow(request.params.key)
})

defineApi({
    channel: IPC_CHANNELS.plugin.grant,
    httpMethod: 'POST',
    httpPath: '/api/plugin/grant/:key',
    handler: (request) => {
        // approved 为权限数组，schema 不支持数组，此处断言类型
        const approved = (request.body as { approved?: unknown } | null)?.approved
        if (!Array.isArray(approved)) {
            throw new Error('approved 必须是权限数组')
        }
        return pluginManager.grantPermissions(request.params.key, approved as PluginPermission[])
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.uninstall,
    httpMethod: 'POST',
    httpPath: '/api/plugin/uninstall/:key',
    handler: async (request) => {
        // 卸载前先关闭独立窗口（窗口里的页面仍指向即将被删的插件目录）
        closePluginWindow(request.params.key)
        await pluginManager.uninstall(request.params.key)
        return true
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.bridge,
    httpMethod: 'POST',
    httpPath: '/api/plugin/bridge',
    schema: {
        key: { type: 'string', required: true, maxLength: 128 },
        method: { type: 'string', required: true, maxLength: 64 }
    },
    handler: (request) => {
        // 页面桥接：方法名与参数由页面 SDK 约定，宿主按权限门控后执行
        const body = request.body as PluginBridgeDTO
        return pluginManager.bridgeCall(body.key, body.method, body.params ?? {})
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.importPreview,
    httpMethod: 'POST',
    httpPath: '/api/plugin/import-preview',
    handler: async () => {
        // 第一步：主进程弹系统文件框选择插件 zip，解压到临时目录解析 manifest 返回权限预览
        const result = await dialog.showOpenDialog({
            title: '选择插件压缩包',
            message: '选择插件 zip（内部含 manifest.json 与入口文件）',
            properties: ['openFile'],
            filters: [{ name: '插件压缩包', extensions: ['zip'] }]
        })
        if (result.canceled || !result.filePaths[0]) {
            return null
        }
        return pluginManager.previewImportZip(result.filePaths[0])
    }
})

defineApi({
    channel: IPC_CHANNELS.plugin.importConfirm,
    httpMethod: 'POST',
    httpPath: '/api/plugin/import-confirm',
    schema: pluginImportConfirmSchema,
    handler: (request) => {
        // 第二步：按用户确认的权限子集复制插件包并加载（approved 数组由 handler 断言）
        const body = request.body as PluginImportConfirmDTO
        const approved = Array.isArray(body.approved) ? body.approved : []
        try {
            return pluginManager.confirmImport(body.sourceDir, approved)
        } finally {
            // zip 导入解压出的临时目录：导入完成后清理（目录导入无 staging，忽略）
            pluginManager.cleanupImport((body as { stagingDir?: string }).stagingDir ?? undefined)
        }
    }
})

// ---------------------------------------------------------------------------
// 文件管理：浏览文件管理根目录 / 读写文本 / 系统打开二进制文件
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.file.dataDir,
    httpMethod: 'GET',
    httpPath: '/api/file/data-dir',
    handler: () => getFileRoot()
})

defineApi({
    channel: IPC_CHANNELS.file.search,
    httpMethod: 'GET',
    httpPath: '/api/file/search',
    handler: (request) => searchFiles(request.params.keyword || '')
})

defineApi({
    channel: IPC_CHANNELS.file.list,
    httpMethod: 'GET',
    httpPath: '/api/file/list',
    handler: (request) => listDirectory(request.params.dir || undefined)
})

defineApi({
    channel: IPC_CHANNELS.file.create,
    httpMethod: 'POST',
    httpPath: '/api/file/create',
    schema: fileCreateSchema,
    handler: (request) => {
        const body = request.body as {
            dir?: string
            name: string
            isDir: boolean
            content?: string
        }
        return createEntry(body.dir, body.name, body.isDir, body.content)
    }
})

defineApi({
    channel: IPC_CHANNELS.file.read,
    httpMethod: 'GET',
    httpPath: '/api/file/read',
    handler: (request) => readTextFile(request.params.path)
})

defineApi({
    channel: IPC_CHANNELS.file.probe,
    httpMethod: 'GET',
    httpPath: '/api/file/probe',
    handler: (request) => probeFile(request.params.path)
})

defineApi({
    channel: IPC_CHANNELS.file.write,
    httpMethod: 'POST',
    httpPath: '/api/file/write',
    schema: fileWriteSchema,
    handler: (request) => {
        const body = request.body as {
            path: string
            content: string
            encoding?: string
            bom?: boolean
            expected?: FileTextContent
        }
        return writeTextFile(body.path, body.content, body.encoding, body.bom, body.expected)
    }
})

defineApi({
    channel: IPC_CHANNELS.file.saveImage,
    httpMethod: 'POST',
    httpPath: '/api/file/save-image',
    schema: fileSaveImageSchema,
    handler: (request) => {
        const body = request.body as { path: string; mime: string; base64: string }
        return saveClipboardImage(body.path, body.mime, body.base64)
    }
})

defineApi({
    channel: IPC_CHANNELS.file.shareMarkdown,
    httpMethod: 'POST',
    httpPath: '/api/file/share-markdown',
    schema: fileShareMarkdownSchema,
    handler: (request) => {
        const body = request.body as { path: string; content?: string }
        return shareMarkdown(body.path, body.content)
    }
})

defineApi({
    channel: IPC_CHANNELS.file.open,
    httpMethod: 'POST',
    httpPath: '/api/file/open',
    schema: fileOpenSchema,
    handler: (request) => {
        const { path, reveal } = request.body as { path: string; reveal?: boolean }
        return openWithSystem(path, reveal)
    }
})

defineApi({
    channel: IPC_CHANNELS.file.rename,
    httpMethod: 'POST',
    httpPath: '/api/file/rename',
    schema: fileRenameSchema,
    handler: (request) => {
        const body = request.body as { path: string; newName: string }
        // 任务工作目录不再在此同步：标记文件随目录走，监听器触发 reconcileWorkdirs 归一化校正
        return renamePath(body.path, body.newName)
    }
})

/**
 * 解析同名冲突处理方式（非法值返回 undefined，走后端默认 skip）
 *
 * @param value 请求体中的 onConflict 字段
 * @returns 冲突处理方式或 undefined
 */
function parseConflictMode(value: unknown): 'skip' | 'overwrite' | 'rename' | undefined {
    return value === 'skip' || value === 'overwrite' || value === 'rename' ? value : undefined
}

defineApi({
    channel: IPC_CHANNELS.file.delete,
    httpMethod: 'POST',
    httpPath: '/api/file/delete',
    handler: (request) => deleteMany(readFileRemovalPaths(request.body))
})

defineApi({
    channel: IPC_CHANNELS.file.trash,
    httpMethod: 'POST',
    httpPath: '/api/file/trash',
    handler: (request) => trashMany(readFileRemovalPaths(request.body))
})

/** 校验移除操作的路径数组，拒绝缺失或非字符串条目。 */
function readFileRemovalPaths(body: unknown): string[] {
    const paths = (body as { paths?: unknown })?.paths
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string')) {
        throw new Error('参数错误：paths 必须是字符串数组')
    }
    return paths
}

defineApi({
    channel: IPC_CHANNELS.file.move,
    httpMethod: 'POST',
    httpPath: '/api/file/move',
    schema: fileMoveSchema,
    handler: async (request) => {
        const body = request.body as { paths?: unknown; toDir?: unknown; onConflict?: unknown }
        // paths 为数组，schema 层只校验 toDir，此处补充校验（与 copyToClipboard 一致）
        if (!Array.isArray(body.paths) || body.paths.some((p) => typeof p !== 'string')) {
            throw new Error('参数错误：paths 必须是字符串数组')
        }
        const toDir = typeof body.toDir === 'string' ? body.toDir : ''
        // 任务工作目录不再在此同步：标记文件随目录走，监听器触发 reconcileWorkdirs 归一化校正
        return moveMany(body.paths as string[], toDir, {
            onConflict: parseConflictMode(body.onConflict)
        })
    }
})

defineApi({
    channel: IPC_CHANNELS.file.copyToClipboard,
    httpMethod: 'POST',
    httpPath: '/api/file/copy-to-clipboard',
    handler: async (request) => {
        const paths = (request.body as { paths?: unknown })?.paths
        // 入口与结果均落日志，便于排查「复制无反应」是请求未到还是写入失败
        logger.info(
            `剪贴板复制请求：${Array.isArray(paths) ? `${paths.length} 个路径（${String(paths[0]).slice(0, 60)}…）` : '参数非法'}`
        )
        if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) {
            throw new Error('参数错误：paths 必须是字符串数组')
        }
        const result = await writeFilesToClipboard(paths as string[])
        logger.info(`剪贴板复制结果：${result ? '成功' : '失败（原因见上一条 error）'}`)
        return result
    }
})

defineApi({
    channel: IPC_CHANNELS.file.paste,
    httpMethod: 'POST',
    httpPath: '/api/file/paste',
    schema: filePasteSchema,
    handler: (request) => {
        const body = request.body as { dir?: string; sources?: unknown; onConflict?: unknown }
        const sources = Array.isArray(body.sources)
            ? body.sources.filter((s): s is string => typeof s === 'string')
            : undefined
        return pasteEntries(body.dir, sources, { onConflict: parseConflictMode(body.onConflict) })
    }
})

defineApi({
    channel: IPC_CHANNELS.file.clipboardPaths,
    httpMethod: 'GET',
    httpPath: '/api/file/clipboard-paths',
    handler: () => readFilesFromClipboard()
})

defineApi({
    channel: IPC_CHANNELS.file.checkConflicts,
    httpMethod: 'POST',
    httpPath: '/api/file/check-conflicts',
    handler: (request) => {
        const body = request.body as { paths?: unknown; toDir?: unknown }
        if (!Array.isArray(body.paths) || body.paths.some((p) => typeof p !== 'string')) {
            throw new Error('参数错误：paths 必须是字符串数组')
        }
        const toDir = typeof body.toDir === 'string' ? body.toDir : ''
        return checkConflicts(body.paths as string[], toDir)
    }
})

defineApi({
    channel: IPC_CHANNELS.file.createTemp,
    httpMethod: 'POST',
    httpPath: '/api/file/create-temp',
    handler: () => createTempFile()
})

defineApi({
    channel: IPC_CHANNELS.file.saveAs,
    httpMethod: 'POST',
    httpPath: '/api/file/save-as',
    schema: fileSaveAsSchema,
    handler: (request) => {
        const body = request.body as {
            path: string
            content: string
            defaultDir?: string
            suggestedName?: string
        }
        return saveTextAs(body.path, body.content, body.defaultDir, body.suggestedName)
    }
})

// ---------------------------------------------------------------------------
// 应用设置：文件管理 / 插件访问根目录（默认 data/corex，与程序数据目录分离）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.settings.get,
    httpMethod: 'GET',
    httpPath: '/api/settings',
    handler: () => getSettings()
})

defineApi({
    channel: IPC_CHANNELS.settings.setOpenAtLogin,
    httpMethod: 'PUT',
    httpPath: '/api/settings/open-at-login',
    schema: setEnabledSchema,
    handler: (request) => setOpenAtLogin((request.body as { enabled: boolean }).enabled)
})

defineApi({
    channel: IPC_CHANNELS.settings.setFileRoot,
    httpMethod: 'PUT',
    httpPath: '/api/settings/file-root',
    schema: setFileRootSchema,
    handler: (request) => {
        const settings = setFileRoot((request.body as { path: string }).path)
        // 根目录变化后重启文件监听，保证后续变化事件落在新目录上
        startFileWatcher(getFileRoot())
        return settings
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.resetFileRoot,
    httpMethod: 'POST',
    httpPath: '/api/settings/file-root/reset',
    handler: () => {
        const settings = resetFileRoot()
        // 恢复默认根目录后同样重启文件监听
        startFileWatcher(getFileRoot())
        return settings
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.chooseDir,
    httpMethod: 'POST',
    httpPath: '/api/settings/choose-dir',
    handler: async () => {
        const result = await dialog.showOpenDialog({
            title: '选择文件管理根目录',
            properties: ['openDirectory', 'createDirectory']
        })
        return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.setVersionControl,
    httpMethod: 'PUT',
    httpPath: '/api/settings/version-control',
    schema: setVersionControlSchema,
    handler: (request) => setVersionControl((request.body as { enabled: boolean }).enabled)
})

defineApi({
    channel: IPC_CHANNELS.settings.setShowHiddenFiles,
    httpMethod: 'PUT',
    httpPath: '/api/settings/show-hidden-files',
    schema: setEnabledSchema,
    handler: (request) => setShowHiddenFiles((request.body as { enabled: boolean }).enabled)
})

defineApi({
    channel: IPC_CHANNELS.settings.setAutoSave,
    httpMethod: 'PUT',
    httpPath: '/api/settings/auto-save',
    schema: setEnabledSchema,
    handler: (request) => setAutoSave((request.body as { enabled: boolean }).enabled)
})

defineApi({
    channel: IPC_CHANNELS.settings.setWrapFileTabs,
    httpMethod: 'PUT',
    httpPath: '/api/settings/wrap-file-tabs',
    schema: setEnabledSchema,
    handler: (request) => setWrapFileTabs((request.body as { enabled: boolean }).enabled)
})

defineApi({
    channel: IPC_CHANNELS.settings.setMotionEnabled,
    httpMethod: 'PUT',
    httpPath: '/api/settings/motion-enabled',
    schema: setEnabledSchema,
    handler: (request) => setMotionEnabled((request.body as { enabled: boolean }).enabled)
})

defineApi({
    channel: IPC_CHANNELS.settings.setEditorFontSize,
    httpMethod: 'PUT',
    httpPath: '/api/settings/editor-font-size',
    schema: setEditorFontSizeSchema,
    handler: (request) => setEditorFontSize((request.body as { size: number }).size)
})

defineApi({
    channel: IPC_CHANNELS.settings.setEditorPairs,
    httpMethod: 'PUT',
    httpPath: '/api/settings/editor-pairs',
    schema: setEditorPairsSchema,
    handler: (request) => setEditorPairs(request.body as Parameters<typeof setEditorPairs>[0])
})

defineApi({
    channel: IPC_CHANNELS.settings.setFontFamily,
    httpMethod: 'PUT',
    httpPath: '/api/settings/font-family',
    schema: setFontFamilySchema,
    handler: (request) => setFontFamily((request.body as { family: string }).family)
})

defineApi({
    channel: IPC_CHANNELS.fonts.list,
    httpMethod: 'GET',
    httpPath: '/api/fonts',
    handler: () => listSystemFonts()
})

defineApi({
    channel: IPC_CHANNELS.settings.setKbAutoMaintain,
    httpMethod: 'PUT',
    httpPath: '/api/settings/kb-auto-maintain',
    schema: setEnabledSchema,
    handler: (request) => {
        const enabled = (request.body as { enabled: boolean }).enabled
        // 先持久化开关，再联动自动维护服务（开启立即触发一轮，关闭取消排队）
        const settings = persistKbAutoMaintain(enabled)
        switchKbAutoMaintain(enabled)
        return settings
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.setKbIdleUnload,
    httpMethod: 'PUT',
    httpPath: '/api/settings/kb-idle-unload',
    schema: setKbIdleUnloadSchema,
    handler: (request) => setKbIdleUnload((request.body as { minutes: number }).minutes)
})

defineApi({
    channel: IPC_CHANNELS.settings.setSmartRetrieval,
    httpMethod: 'PUT',
    httpPath: '/api/settings/smart-retrieval',
    schema: setEnabledSchema,
    handler: (request) => {
        const enabled = (request.body as { enabled: boolean }).enabled
        // 只切换智能检索开关（其余检索参数保持不变，配置指纹随之变化使缓存失效）
        return setSmartRetrieval(enabled)
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.kbModelStatus,
    httpMethod: 'GET',
    httpPath: '/api/settings/kb-models/status',
    handler: () => kbModelInstallService.getKbLocalModelsStatus()
})

defineApi({
    channel: IPC_CHANNELS.settings.installKbModel,
    httpMethod: 'POST',
    httpPath: '/api/settings/kb-models/install',
    handler: (request) => {
        const { model, zipPath } = request.body as { model?: string; zipPath?: unknown }
        if (model !== 'rewrite' && model !== 'rerank') {
            throw new Error('model 必须是 rewrite 或 rerank')
        }
        return kbModelInstallService.installKbModel(
            model,
            typeof zipPath === 'string' ? zipPath : undefined
        )
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.removeKbModel,
    httpMethod: 'POST',
    httpPath: '/api/settings/kb-models/remove',
    handler: (request) => {
        const { model } = request.body as { model?: string }
        if (model !== 'rewrite' && model !== 'rerank') {
            throw new Error('model 必须是 rewrite 或 rerank')
        }
        return kbModelInstallService.removeKbLocalModel(model)
    }
})

// ---------------------------------------------------------------------------
// 浏览器操作（设置 → 浏览器：行为参数 / 工具开关）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.browser.getSettings,
    httpMethod: 'GET',
    httpPath: '/api/browser/settings',
    handler: () => getBrowserSettings()
})

defineApi({
    channel: IPC_CHANNELS.browser.updateSettings,
    httpMethod: 'POST',
    httpPath: '/api/browser/settings',
    schema: browserUpdateSettingsSchema,
    handler: (request) => setBrowserSettings(request.body as Partial<BrowserSettings>)
})

defineApi({
    channel: IPC_CHANNELS.browser.modelStatus,
    httpMethod: 'GET',
    httpPath: '/api/browser/model/status',
    handler: () => getLayaModelStatus()
})

defineApi({
    channel: IPC_CHANNELS.browser.installModel,
    httpMethod: 'POST',
    httpPath: '/api/browser/model/install',
    schema: browserModelInstallSchema,
    handler: (request) =>
        installLayaModel((request.body as { zipPath?: string } | undefined)?.zipPath)
})

defineApi({
    channel: IPC_CHANNELS.browser.removeModel,
    httpMethod: 'POST',
    httpPath: '/api/browser/model/remove',
    handler: () => removeLayaModel()
})

defineApi({
    channel: IPC_CHANNELS.browser.testModel,
    httpMethod: 'POST',
    httpPath: '/api/browser/model/test',
    // 原生能力测试：按弹窗填写的问题（choice / score / noul）跑一次推理（校验在服务层）
    handler: (request) => testLayaModel(request.body as BrowserModelTestInput | undefined)
})

defineApi({
    channel: IPC_CHANNELS.browser.layaApiInfo,
    httpMethod: 'GET',
    httpPath: '/api/browser/laya-api',
    handler: () => getLayaApiInfo()
})

defineApi({
    channel: IPC_CHANNELS.browser.setLayaApiEnabled,
    httpMethod: 'PUT',
    httpPath: '/api/browser/laya-api',
    handler: (request) => setLayaApiEnabled((request.body as { enabled: boolean }).enabled === true)
})

defineApi({
    channel: IPC_CHANNELS.settings.setKbRetrievalConfig,
    httpMethod: 'PUT',
    httpPath: '/api/settings/kb-retrieval-config',
    handler: (request) => {
        // 嵌套对象由 setKbRetrievalConfig 内部经 shared/validate 有界校验，越界整体拒绝
        return setKbRetrievalConfig(request.body as KbRetrievalConfig)
    }
})

defineApi({
    channel: IPC_CHANNELS.settings.setMemorySettings,
    httpMethod: 'PUT',
    httpPath: '/api/settings/memory-settings',
    schema: memSettingsSchema,
    handler: (request) => {
        const patch = request.body as MemorySettingsPatch
        // 自动维护开关联动调度器（开启立即执行一轮，关闭停表）
        if (patch.autoMaintain !== undefined) {
            setMemoryAutoMaintain(patch.autoMaintain)
        }
        return setMemorySettings(patch)
    }
})

// ---------------------------------------------------------------------------
// 文件版本控制：初始化（设置页开关） / 状态 / 提交 / 历史 / 回退
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.git.status,
    httpMethod: 'GET',
    httpPath: '/api/git/status',
    handler: () => getGitStatus(getFileRoot())
})

defineApi({
    channel: IPC_CHANNELS.git.commit,
    httpMethod: 'POST',
    httpPath: '/api/git/commit',
    schema: gitCommitSchema,
    handler: (request) =>
        commitGitChanges(getFileRoot(), (request.body as { message: string }).message)
})

defineApi({
    channel: IPC_CHANNELS.git.log,
    httpMethod: 'GET',
    httpPath: '/api/git/log',
    handler: () => listGitVersions(getFileRoot())
})

defineApi({
    channel: IPC_CHANNELS.git.rollback,
    httpMethod: 'POST',
    httpPath: '/api/git/rollback',
    schema: gitRollbackSchema,
    handler: (request) => rollbackGitTo(getFileRoot(), (request.body as { hash: string }).hash)
})

defineApi({
    channel: IPC_CHANNELS.git.currentBranch,
    httpMethod: 'POST',
    httpPath: '/api/git/branch',
    schema: { dir: { type: 'string', required: true, maxLength: 500 } },
    handler: (request) => {
        // 相对路径相对文件管理根解析，绝对路径直接用（工作区分支展示）
        const dir = String((request.body as { dir?: unknown }).dir ?? '')
        const absolute = isAbsolute(dir) ? dir : join(getFileRoot(), dir)
        return getGitBranchName(absolute)
    }
})

// ---------------------------------------------------------------------------
// 知识库：文件向量化 + 语义检索
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.kb.scan,
    httpMethod: 'GET',
    httpPath: '/api/kb/scan',
    handler: () => scanKb()
})

defineApi({
    channel: IPC_CHANNELS.kb.overview,
    httpMethod: 'GET',
    httpPath: '/api/kb/overview',
    handler: (request) =>
        // 概览：分页文件列表 + 统计（一次扫描产出，滚动翻页只取当前页）
        getKbOverview({
            offset: parseOptionalId(request.params.offset),
            limit: parseOptionalId(request.params.limit),
            refresh: parseOptionalBoolean(request.params.refresh) === true
        })
})

/**
 * 提取批量处理结果中的首条失败原因（供进度汇总展示）
 *
 * @param items 处理条目列表
 * @returns 首条失败原因（无失败返回空串）
 */
function firstFailureError(items: Array<{ ok: boolean; error?: string }>): string {
    return items.find((item) => !item.ok)?.error ?? ''
}

defineApi({
    channel: IPC_CHANNELS.kb.vectorize,
    httpMethod: 'POST',
    httpPath: '/api/kb/vectorize',
    schema: kbVectorizeSchema,
    handler: async (request) => {
        const body = request.body as { paths?: string[] } | null
        const paths = body?.paths
        if (!paths || !Array.isArray(paths)) {
            throw new Error('paths 必须是文件路径数组')
        }
        const total = paths.length
        // 取得向量化闸门后才推送进度，排队时不覆盖当前轮次的进度
        const result = await vectorizeFiles(paths, (done) => {
            publishKbProgress({
                running: true,
                title: '手动向量化',
                phase: 'vectorize',
                done,
                total,
                current: basename(paths[done])
            })
        })
        if (total > 0) {
            // 阶段补满 100% 后推送汇总（进度条停留展示）
            publishKbProgress({
                running: true,
                title: '手动向量化',
                phase: 'vectorize',
                done: total,
                total,
                current: ''
            })
            publishKbProgress({
                running: false,
                title: '手动向量化',
                result: {
                    converted: 0,
                    vectorized: result.ok,
                    skipped: 0,
                    failed: result.failed,
                    ...(result.failed > 0 ? { error: firstFailureError(result.items) } : {})
                }
            })
        }
        return result
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.search,
    httpMethod: 'GET',
    httpPath: '/api/kb/search',
    handler: (request) =>
        searchKb(
            request.params.query || '',
            parseOptionalId(request.params.top),
            request.params.mode === 'semantic' || request.params.mode === 'keyword'
                ? request.params.mode
                : 'hybrid',
            request.params.display === 'file' ? 'file' : 'content',
            {
                rewrite: parseOptionalBoolean(request.params.rewrite),
                rerank: parseOptionalBoolean(request.params.rerank)
            }
        )
})

defineApi({
    channel: IPC_CHANNELS.kb.grep,
    httpMethod: 'POST',
    httpPath: '/api/kb/grep',
    schema: kbGrepSchema,
    handler: (request) => {
        // 文件内容匹配：直接扫原文，不走向量索引（未索引 / 仅元信息 / 已跳过文件同样可搜）
        const body = (request.body ?? {}) as Partial<KbGrepOptions>
        return grepKbFiles({
            query: String(body.query ?? ''),
            useRegex: body.useRegex === true,
            caseSensitive: body.caseSensitive === true,
            wholeWord: body.wholeWord === true,
            fileNameOnly: body.fileNameOnly === true
        })
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.click,
    httpMethod: 'POST',
    httpPath: '/api/kb/click',
    schema: kbClickSchema,
    handler: (request) => {
        // fire-and-forget 埋点：点击计数 +1（兼容保留，等价 feedback(click)）
        incrementClick((request.body as { file_path: string }).file_path)
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.feedback,
    httpMethod: 'POST',
    httpPath: '/api/kb/feedback',
    schema: kbFeedbackSchema,
    handler: (request) => {
        // fire-and-forget 埋点：click / dwell / skip / helpful / unhelpful
        // （三因子重排的点击因子按 feedback 表半衰衰减计数）
        const body = request.body as {
            file_path: string
            event_type: 'click' | 'dwell' | 'skip' | 'helpful' | 'unhelpful'
            dwell_ms?: number
        }
        recordFeedback({
            file_path: body.file_path,
            event_type: body.event_type,
            ...(typeof body.dwell_ms === 'number' ? { dwell_ms: body.dwell_ms } : {})
        })
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.similar,
    httpMethod: 'GET',
    httpPath: '/api/kb/similar',
    handler: (request) => {
        const path = request.params.path
        if (!path) {
            throw new Error('缺少 path 参数')
        }
        return similarFiles(path, parseOptionalId(request.params.top))
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.cleanOrphans,
    httpMethod: 'POST',
    httpPath: '/api/kb/clean-orphans',
    handler: () => cleanOrphanedKb()
})

defineApi({
    channel: IPC_CHANNELS.kb.clear,
    httpMethod: 'POST',
    httpPath: '/api/kb/clear',
    schema: kbClearSchema,
    handler: async (request) => {
        const body = request.body as { paths?: string[] } | null
        const paths = body?.paths
        let lastDone = 0
        let lastTotal = 0
        // 清空索引也推送进度（全量清空按文件分批，渲染层经浮动进度条展示）
        const result = await clearKb(paths, (done, total, current) => {
            lastDone = done
            lastTotal = total
            publishKbProgress({
                running: true,
                title: '清空索引',
                phase: 'clear',
                done,
                total,
                current: current || ''
            })
        })
        if (lastTotal > 0) {
            // 阶段补满后推送汇总（进度条停留展示）
            publishKbProgress({
                running: true,
                title: '清空索引',
                phase: 'clear',
                done: lastDone,
                total: lastTotal,
                current: ''
            })
            publishKbProgress({
                running: false,
                title: '清空索引',
                result: {
                    converted: 0,
                    vectorized: 0,
                    skipped: 0,
                    failed: 0,
                    cleared: result
                }
            })
        }
        // 知识库 ↔ 记忆联动（P5）：索引变更后校正记忆的失效关联（指向已删文件的链接清空）
        memoryService.reconcileLinks()
        return result
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.stats,
    httpMethod: 'GET',
    httpPath: '/api/kb/stats',
    handler: () => getKbStats()
})

defineApi({
    channel: IPC_CHANNELS.kb.convertScan,
    httpMethod: 'GET',
    httpPath: '/api/kb/convert-scan',
    handler: (request) =>
        // 文档转换列表滚动分页：只返回当前页 + 总数 + 全部待转换路径（供全选）
        scanDocsPage({
            offset: parseOptionalId(request.params.offset),
            limit: parseOptionalId(request.params.limit)
        })
})

defineApi({
    channel: IPC_CHANNELS.kb.skipped,
    httpMethod: 'GET',
    httpPath: '/api/kb/skipped',
    handler: () => listSkippedFiles()
})

defineApi({
    channel: IPC_CHANNELS.kb.unskip,
    httpMethod: 'POST',
    httpPath: '/api/kb/unskip',
    schema: kbUnskipSchema,
    handler: async (request) => {
        const cleared = await unskipFiles((request.body as { paths?: string[] } | null)?.paths)
        // 跳过标记已清除：文件回到待处理，分页扫描缓存立即失效
        invalidateKbScanCache()
        return cleared
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.rebuild,
    httpMethod: 'POST',
    httpPath: '/api/kb/rebuild',
    handler: async () => {
        const result = await rebuildKb({
            // 清空 + 重新向量化两个阶段都推送到浮动进度条（title 统一为「重建索引」）
            onClear: (done, total, current) => {
                publishKbProgress({
                    running: true,
                    title: '重建索引',
                    phase: 'clear',
                    done,
                    total,
                    current
                })
            },
            onVectorize: (done, total, current) => {
                publishKbProgress({
                    running: true,
                    title: '重建索引',
                    phase: 'vectorize',
                    done,
                    total,
                    current
                })
            }
        })
        publishKbProgress({
            running: false,
            title: '重建索引',
            result: {
                converted: 0,
                vectorized: result.ok,
                skipped: 0,
                failed: result.failed
            }
        })
        return result
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.convert,
    httpMethod: 'POST',
    httpPath: '/api/kb/convert',
    schema: kbConvertSchema,
    handler: async (request) => {
        const body = request.body as { paths?: string[] } | null
        const paths = body?.paths
        if (!paths || !Array.isArray(paths)) {
            throw new Error('paths 必须是文件路径数组')
        }
        const total = paths.length
        // 手动转换也推送进度事件（渲染层经浮动进度条展示，复用自动维护链路）
        if (total > 0) {
            publishKbProgress({
                running: true,
                title: '文档转换',
                phase: 'convert',
                done: 0,
                total,
                current: ''
            })
        }
        const result = await convertDocs(paths, (done) => {
            publishKbProgress({
                running: true,
                title: '文档转换',
                phase: 'convert',
                done,
                total,
                current: basename(paths[done])
            })
        })
        if (total > 0) {
            // 阶段补满 100% 后推送汇总（进度条停留展示）
            publishKbProgress({
                running: true,
                title: '文档转换',
                phase: 'convert',
                done: total,
                total,
                current: ''
            })
            publishKbProgress({
                running: false,
                title: '文档转换',
                result: {
                    converted: result.ok,
                    vectorized: 0,
                    skipped: 0,
                    failed: result.failed,
                    ...(result.failed > 0 ? { error: firstFailureError(result.items) } : {})
                }
            })
        }
        return result
    }
})

defineApi({
    channel: IPC_CHANNELS.kb.docLinks,
    httpMethod: 'GET',
    httpPath: '/api/kb/doc-links',
    handler: () => listDocLinks()
})

// ---------------------------------------------------------------------------
// AI 记忆：跨会话长期记忆（复用向量引擎，与知识库平级）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.mem.add,
    httpMethod: 'POST',
    httpPath: '/api/mem/add',
    schema: memAddSchema,
    handler: async (request) => memoryService.add(request.body as AddMemoryInput)
})

defineApi({
    channel: IPC_CHANNELS.mem.update,
    httpMethod: 'POST',
    httpPath: '/api/mem/update',
    schema: memUpdateSchema,
    handler: (request) =>
        memoryService.update(validateId(request.params.id), request.body as UpdateMemoryInput)
})

defineApi({
    channel: IPC_CHANNELS.mem.recall,
    httpMethod: 'GET',
    httpPath: '/api/mem/recall',
    handler: (request) =>
        memoryService.recall(request.params.context || '', {
            top: parseOptionalId(request.params.top),
            type: parseOptionalMemoryType(request.params.type),
            minImportance: parseOptionalId(request.params.minImportance),
            sourceId: request.params.sourceId || undefined,
            projectKey: request.params.projectKey
        })
})

defineApi({
    channel: IPC_CHANNELS.mem.search,
    httpMethod: 'GET',
    httpPath: '/api/mem/search',
    handler: (request) =>
        memoryService.search(request.params.query || '', {
            top: parseOptionalId(request.params.top),
            type: parseOptionalMemoryType(request.params.type),
            projectKey: request.params.projectKey
        })
})

defineApi({
    channel: IPC_CHANNELS.mem.list,
    httpMethod: 'GET',
    httpPath: '/api/mem/list',
    handler: (request) =>
        memoryService.list({
            type: parseOptionalMemoryType(request.params.type),
            status:
                request.params.status === 'forgotten'
                    ? 'forgotten'
                    : request.params.status === 'active'
                      ? 'active'
                      : undefined,
            keyword: request.params.keyword || undefined,
            sourceId: request.params.sourceId || undefined,
            projectKey: request.params.projectKey
        })
})

defineApi({
    channel: IPC_CHANNELS.mem.get,
    httpMethod: 'GET',
    httpPath: '/api/mem/get',
    handler: (request) => memoryService.get(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.mem.remove,
    httpMethod: 'POST',
    httpPath: '/api/mem/remove',
    schema: memRemoveSchema,
    handler: (request) => {
        const body = (request.body ?? {}) as { permanent?: boolean }
        memoryService.remove(validateId(request.params.id), { permanent: body.permanent === true })
    }
})

defineApi({
    channel: IPC_CHANNELS.mem.resolveLink,
    httpMethod: 'GET',
    httpPath: '/api/mem/resolve-link',
    handler: (request) => memoryService.resolveLink(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.mem.stats,
    httpMethod: 'GET',
    httpPath: '/api/mem/stats',
    handler: () => memoryService.stats()
})

defineApi({
    channel: IPC_CHANNELS.mem.merge,
    httpMethod: 'POST',
    httpPath: '/api/mem/merge',
    handler: (request) => memoryService.merge(parseOptionalId(request.params.threshold))
})

defineApi({
    channel: IPC_CHANNELS.mem.cleanup,
    httpMethod: 'POST',
    httpPath: '/api/mem/cleanup',
    handler: () => memoryService.cleanup()
})

// ---------------------------------------------------------------------------
// MCP 服务：外部 AI 工具接入（信息 / 开关）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.mcp.info,
    httpMethod: 'GET',
    httpPath: '/api/mcp/info',
    handler: () => getMcpInfo()
})

defineApi({
    channel: IPC_CHANNELS.mcp.setEnabled,
    httpMethod: 'PUT',
    httpPath: '/api/mcp/set-enabled',
    schema: setEnabledSchema,
    handler: async (request) => {
        const enabled = (request.body as { enabled: boolean }).enabled
        return setMcpEnabled(enabled)
    }
})

// ---------------------------------------------------------------------------
// 局域网传输（手机 ↔ 电脑 互传文件 / 剪贴板 / 文字）
// ---------------------------------------------------------------------------

defineApi({
    channel: IPC_CHANNELS.transfer.status,
    httpMethod: 'GET',
    httpPath: '/api/transfer/status',
    handler: () => getTransferStatus()
})

defineApi({
    channel: IPC_CHANNELS.transfer.start,
    httpMethod: 'POST',
    httpPath: '/api/transfer/start',
    handler: (request) => startTransfer((request.body as { port?: number } | undefined)?.port)
})

defineApi({
    channel: IPC_CHANNELS.transfer.stop,
    httpMethod: 'POST',
    httpPath: '/api/transfer/stop',
    handler: () => stopTransfer()
})

defineApi({
    channel: IPC_CHANNELS.transfer.setAddress,
    httpMethod: 'POST',
    httpPath: '/api/transfer/address',
    schema: transferAddressSchema,
    handler: (request) => setTransferAddress((request.body as { address: string }).address)
})

defineApi({
    channel: IPC_CHANNELS.transfer.rotateToken,
    httpMethod: 'POST',
    httpPath: '/api/transfer/rotate-token',
    handler: () => rotateTransferAccessToken()
})

defineApi({
    channel: IPC_CHANNELS.transfer.qrcode,
    httpMethod: 'GET',
    httpPath: '/api/transfer/qrcode',
    handler: (request) => getTransferQrcode(request.params.address || undefined)
})

defineApi({
    channel: IPC_CHANNELS.transfer.deviceList,
    httpMethod: 'GET',
    httpPath: '/api/transfer/device/list',
    handler: () => listTransferDevices()
})

defineApi({
    channel: IPC_CHANNELS.transfer.deviceUpdate,
    httpMethod: 'POST',
    httpPath: '/api/transfer/device/update/:id',
    handler: (request) =>
        updateTransferDevice(
            request.params.id,
            request.body as { name?: string; blocked?: boolean }
        )
})

defineApi({
    channel: IPC_CHANNELS.transfer.deviceRemove,
    httpMethod: 'DELETE',
    httpPath: '/api/transfer/device/:id',
    handler: (request) => removeTransferDevice(request.params.id)
})

defineApi({
    channel: IPC_CHANNELS.transfer.messageList,
    httpMethod: 'GET',
    httpPath: '/api/transfer/message/list',
    handler: (request) =>
        listTransferMessages({
            kind: normalizeTransferKind(request.params.kind),
            limit: Number(request.params.limit) || undefined,
            before: Number(request.params.before) || undefined
        })
})

defineApi({
    channel: IPC_CHANNELS.transfer.messageSend,
    httpMethod: 'POST',
    httpPath: '/api/transfer/message/send',
    schema: transferContentSchema,
    handler: (request) => sendTransferMessage((request.body as { content: string }).content)
})

defineApi({
    channel: IPC_CHANNELS.transfer.messageRemove,
    httpMethod: 'DELETE',
    httpPath: '/api/transfer/message/:id',
    handler: (request) => removeTransferMessage(validateId(request.params.id))
})

defineApi({
    channel: IPC_CHANNELS.transfer.messageClear,
    httpMethod: 'POST',
    httpPath: '/api/transfer/message/clear',
    handler: (request) =>
        clearTransferMessages(
            normalizeTransferKind((request.body as { kind?: string } | undefined)?.kind)
        )
})

defineApi({
    channel: IPC_CHANNELS.transfer.clipboardRead,
    httpMethod: 'GET',
    httpPath: '/api/transfer/clipboard/read',
    handler: () => readPcClipboard()
})

defineApi({
    channel: IPC_CHANNELS.transfer.clipboardPush,
    httpMethod: 'POST',
    httpPath: '/api/transfer/clipboard/push',
    handler: (request) =>
        pushClipboardToMobile((request.body as { content?: string } | undefined)?.content)
})

defineApi({
    channel: IPC_CHANNELS.transfer.clipboardWrite,
    httpMethod: 'POST',
    httpPath: '/api/transfer/clipboard/write',
    schema: transferContentSchema,
    handler: (request) => writePcClipboard((request.body as { content: string }).content)
})

defineApi({
    channel: IPC_CHANNELS.transfer.fileList,
    httpMethod: 'GET',
    httpPath: '/api/transfer/file/list',
    handler: (request) => listTransferFiles(normalizeTransferDirection(request.params.direction))
})

defineApi({
    channel: IPC_CHANNELS.transfer.fileAdd,
    httpMethod: 'POST',
    httpPath: '/api/transfer/file/add',
    handler: (request) => addTransferFiles((request.body as { paths: string[] }).paths)
})

defineApi({
    channel: IPC_CHANNELS.transfer.filePick,
    httpMethod: 'POST',
    httpPath: '/api/transfer/file/pick',
    handler: () => pickTransferFiles()
})

defineApi({
    channel: IPC_CHANNELS.transfer.fileRemove,
    httpMethod: 'POST',
    httpPath: '/api/transfer/file/remove/:id',
    handler: (request) =>
        removeTransferFile(
            validateId(request.params.id),
            (request.body as { deleteDisk?: boolean } | undefined)?.deleteDisk === true
        )
})

defineApi({
    channel: IPC_CHANNELS.transfer.fileOpen,
    httpMethod: 'POST',
    httpPath: '/api/transfer/file/open/:id',
    handler: (request) =>
        openTransferFile(
            validateId(request.params.id),
            (request.body as { reveal?: boolean } | undefined)?.reveal === true
        )
})

defineApi({
    channel: IPC_CHANNELS.transfer.settingsGet,
    httpMethod: 'GET',
    httpPath: '/api/transfer/settings',
    handler: () => getTransferSettingsSnapshot()
})

defineApi({
    channel: IPC_CHANNELS.transfer.settingsSet,
    httpMethod: 'POST',
    httpPath: '/api/transfer/settings',
    handler: (request) =>
        updateTransferSettings(request.body as Parameters<typeof updateTransferSettings>[0])
})

defineApi({
    channel: IPC_CHANNELS.transfer.openDir,
    httpMethod: 'POST',
    httpPath: '/api/transfer/open-dir',
    handler: () => openTransferDir()
})

// ---------------------------------------------------------------------------
// 传输适配：把注册表同时接上 IPC 与 HTTP
// ---------------------------------------------------------------------------

/**
 * 把注册表内的全部接口注册为 IPC 处理器
 *
 * 渲染层以 { params, body } 结构调用，handler 与 HTTP 完全一致。
 */
export function registerApiIpc(): void {
    for (const api of getApiRegistry()) {
        ipcMain.handle(
            api.channel,
            async (_event, request: { params: Record<string, string>; body: unknown }) => {
                try {
                    const body = normalizeRequestBody(request?.body, api.schema)
                    return await api.handler({ params: request?.params ?? {}, body })
                } catch (error: unknown) {
                    const message = error instanceof Error ? error.message : String(error)
                    // IPC 接口异常统一落盘（electron 默认只在终端打印，不写日志文件）
                    logger.error(`IPC 接口 ${api.channel} 执行失败：${message}`, error)
                    throw error
                }
            }
        )
    }
}

/**
 * 从注册表生成 HTTP 路由表
 *
 * @returns 路由定义列表，由 HTTP 服务逐条匹配
 */
export function buildHttpRoutes(): Array<ApiDefinition & { pattern: RegExp }> {
    return getApiRegistry().map((api) => {
        // 把 :param 占位转成正则，捕获路径参数
        const pattern = new RegExp(`^${api.httpPath.replace(/:[^/]+/g, '([^/]+)')}$`)
        return { ...api, pattern }
    })
}
