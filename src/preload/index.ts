/**
 * 预加载脚本
 * 通过 contextBridge 向渲染进程暴露最小化的桌面能力
 *
 * IPC 载荷统一为 { params, body } 结构，与 HTTP 路径参数 / 请求体对应，
 * 保证主进程 handler 在两种传输下签名一致。
 */

import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
    AddNodeDTO,
    BindPluginDTO,
    BrowserModelTestInput,
    ComputerActivity,
    CreateFlowDTO,
    CreateTaskDTO,
    CreateTodoDTO,
    ElectronAPI,
    FileTextContent,
    KbDisplayMode,
    KbGrepOptions,
    KbMaintainEvent,
    KbRetrievalConfig,
    KbSearchMode,
    MemorySettingsPatch,
    MoveNodeDTO,
    MoveTaskDTO,
    PublishFlowDTO,
    PluginBridgeDTO,
    PluginImportConfirmDTO,
    PluginInvokeDTO,
    PluginPermission,
    ReportErrorDTO,
    ResolvePluginOptionsDTO,
    RollbackDTO,
    StartRunDTO,
    TaskStatus,
    TodoStatus,
    TransferDirection,
    TransferEvent,
    TransferMessageKind,
    UpdateBindingDTO,
    UpdateFlowDTO,
    UpdateNodeDTO,
    UpdateTaskDTO,
    UpdateTodoDTO
} from '@shared/types'

const electronAPI: ElectronAPI = {
    app: {
        getVersions: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.getVersions, { params: {}, body: undefined }),
        reportError: (dto: ReportErrorDTO) => {
            void ipcRenderer.invoke(IPC_CHANNELS.app.reportError, { params: {}, body: dto })
        },
        chooseExecutable: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.chooseExecutable, { params: {}, body: undefined }),
        chooseAttachment: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.chooseAttachment, {
                params: {},
                body: undefined
            }),
        chooseDirectory: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.chooseDirectory, {
                params: {},
                body: undefined
            }),
        getClipboardFiles: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.getClipboardFiles, {
                params: {},
                body: undefined
            }),
        launchProgram: (path: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.app.launchProgram, { params: {}, body: { path } }),
        listInstalledPrograms: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.listInstalledPrograms, {
                params: {},
                body: undefined
            }),
        listLaunchPrograms: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.listLaunchPrograms, {
                params: {},
                body: undefined
            }),
        addLaunchProgram: (name: string, path: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.app.addLaunchProgram, {
                params: {},
                body: { name, path }
            }),
        removeLaunchProgram: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.app.removeLaunchProgram, {
                params: {},
                body: { id }
            }),
        serverStatus: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.serverStatus, { params: {}, body: undefined }),
        localModelRuntime: () =>
            ipcRenderer.invoke(IPC_CHANNELS.app.localModelRuntime, {
                params: {},
                body: undefined
            })
    },
    flow: {
        list: () => ipcRenderer.invoke(IPC_CHANNELS.flow.list, { params: {}, body: undefined }),
        create: (data: CreateFlowDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.create, { params: {}, body: data }),
        update: (id: number, data: UpdateFlowDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.update, {
                params: { id: String(id) },
                body: data
            }),
        delete: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.delete, {
                params: { id: String(id) },
                body: undefined
            }),
        get: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.get, {
                params: { id: String(id) },
                body: undefined
            }),
        node: {
            add: (data: AddNodeDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.nodeAdd, { params: {}, body: data }),
            update: (id: number, data: UpdateNodeDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.nodeUpdate, {
                    params: { id: String(id) },
                    body: data
                }),
            delete: (id: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.nodeDelete, {
                    params: { id: String(id) },
                    body: undefined
                }),
            move: (id: number, data: MoveNodeDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.nodeMove, {
                    params: { id: String(id) },
                    body: data
                })
        },
        event: {
            bindPlugin: (data: BindPluginDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.bindPlugin, { params: {}, body: data }),
            unbindPlugin: (id: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.unbindPlugin, {
                    params: { id: String(id) },
                    body: undefined
                }),
            updateBinding: (id: number, data: UpdateBindingDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.updateBinding, {
                    params: { id: String(id) },
                    body: data
                })
        },
        publish: (id: number, data: PublishFlowDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.publish, {
                params: { id: String(id) },
                body: data
            }),
        version: {
            list: (flowId: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.versionList, {
                    params: { flowId: String(flowId) },
                    body: undefined
                }),
            get: (id: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.versionGet, {
                    params: { id: String(id) },
                    body: undefined
                }),
            rollback: (flowId: number, data: RollbackDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.versionRollback, {
                    params: { flowId: String(flowId) },
                    body: data
                })
        },
        run: {
            start: (data: StartRunDTO) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.runStart, { params: {}, body: data }),
            stop: (id: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.runStop, {
                    params: { id: String(id) },
                    body: undefined
                }),
            delete: (id: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.runDelete, {
                    params: { id: String(id) },
                    body: undefined
                }),
            list: () =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.runList, { params: {}, body: undefined }),
            get: (id: number) =>
                ipcRenderer.invoke(IPC_CHANNELS.flow.runGet, {
                    params: { id: String(id) },
                    body: undefined
                })
        },
        exportFile: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.export, {
                params: { id: String(id) },
                body: undefined
            }),
        importFile: () =>
            ipcRenderer.invoke(IPC_CHANNELS.flow.import, { params: {}, body: undefined })
    },
    plugin: {
        list: () => ipcRenderer.invoke(IPC_CHANNELS.plugin.list, { params: {}, body: undefined }),
        types: () => ipcRenderer.invoke(IPC_CHANNELS.plugin.types, { params: {}, body: undefined }),
        enable: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.enable, { params: { key }, body: undefined }),
        disable: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.disable, { params: { key }, body: undefined }),
        reload: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.reload, { params: { key }, body: undefined }),
        importPreview: () =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.importPreview, { params: {}, body: undefined }),
        importConfirm: (data: PluginImportConfirmDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.importConfirm, { params: {}, body: data }),
        resolveOptions: (data: ResolvePluginOptionsDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.resolveOptions, { params: {}, body: data }),
        invoke: (data: PluginInvokeDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.invoke, { params: {}, body: data }),
        pageOpen: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.pageOpen, { params: { key }, body: undefined }),
        pageClose: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.pageClose, { params: { key }, body: undefined }),
        openWindow: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.openWindow, {
                params: { key },
                body: undefined
            }),
        bridge: (data: PluginBridgeDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.bridge, { params: {}, body: data }),
        grant: (key: string, approved: PluginPermission[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.grant, { params: { key }, body: { approved } }),
        uninstall: (key: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.uninstall, { params: { key }, body: undefined }),
        power: (key: string, on: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.plugin.power, { params: {}, body: { key, on } })
    },
    file: {
        dataDir: () =>
            ipcRenderer.invoke(IPC_CHANNELS.file.dataDir, { params: {}, body: undefined }),
        search: (keyword: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.search, { params: { keyword }, body: undefined }),
        list: (dir?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.list, {
                params: dir ? { dir } : {},
                body: undefined
            }),
        create: (dir: string | undefined, name: string, isDir: boolean, content?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.create, {
                params: {},
                body: { dir, name, isDir, content }
            }),
        read: (path: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.read, { params: { path }, body: undefined }),
        probe: (path: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.probe, { params: { path }, body: undefined }),
        write: (
            path: string,
            content: string,
            encoding?: string,
            bom?: boolean,
            expected?: FileTextContent
        ) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.write, {
                params: {},
                body: { path, content, encoding, bom, expected }
            }),
        saveImage: (path: string, mime: string, base64: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.saveImage, {
                params: {},
                body: { path, mime, base64 }
            }),
        shareMarkdown: (path: string, content?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.shareMarkdown, {
                params: {},
                body: { path, content }
            }),
        open: (path: string, reveal?: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.open, { params: {}, body: { path, reveal } }),
        rename: (path: string, newName: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.rename, {
                params: {},
                body: { path, newName }
            }),
        delete: (paths: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.delete, { params: {}, body: { paths } }),
        trash: (paths: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.trash, { params: {}, body: { paths } }),
        move: (
            paths: string[],
            toDir: string,
            opts?: { onConflict?: 'skip' | 'overwrite' | 'rename' }
        ) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.move, {
                params: {},
                // onConflict 平铺到 body 顶层（handler 读 body.onConflict，勿嵌套进 opts）
                body: { paths, toDir, onConflict: opts?.onConflict }
            }),
        copyToClipboard: (paths: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.copyToClipboard, {
                params: {},
                body: { paths }
            }),
        paste: (
            dir: string | undefined,
            sources?: string[],
            opts?: { onConflict?: 'skip' | 'overwrite' | 'rename' }
        ) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.paste, {
                params: {},
                // onConflict 平铺到 body 顶层（handler 读 body.onConflict，勿嵌套进 opts）
                body: { dir: dir || undefined, sources, onConflict: opts?.onConflict }
            }),
        clipboardPaths: () =>
            ipcRenderer.invoke(IPC_CHANNELS.file.clipboardPaths, {
                params: {},
                body: undefined
            }),
        checkConflicts: (paths: string[], toDir: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.checkConflicts, {
                params: {},
                body: { paths, toDir }
            }),
        createTemp: () =>
            ipcRenderer.invoke(IPC_CHANNELS.file.createTemp, { params: {}, body: undefined }),
        saveAs: (path: string, content: string, defaultDir?: string, suggestedName?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.file.saveAs, {
                params: {},
                body: { path, content, defaultDir, suggestedName }
            }),
        onChange: (listener) => {
            const handler = (_event: IpcRendererEvent, payload: { paths: string[] }): void => {
                listener(payload.paths)
            }
            ipcRenderer.on(IPC_CHANNELS.file.changed, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.file.changed, handler)
        }
    },
    settings: {
        get: () => ipcRenderer.invoke(IPC_CHANNELS.settings.get, { params: {}, body: undefined }),
        setOpenAtLogin: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setOpenAtLogin, {
                params: {},
                body: { enabled }
            }),
        setFileRoot: (path: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setFileRoot, {
                params: {},
                body: { path }
            }),
        resetFileRoot: () =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.resetFileRoot, {
                params: {},
                body: undefined
            }),
        chooseDir: () =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.chooseDir, { params: {}, body: undefined }),
        setVersionControl: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setVersionControl, {
                params: {},
                body: { enabled }
            }),
        setShowHiddenFiles: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setShowHiddenFiles, {
                params: {},
                body: { enabled }
            }),
        setAutoSave: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setAutoSave, {
                params: {},
                body: { enabled }
            }),
        setMotionEnabled: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setMotionEnabled, {
                params: {},
                body: { enabled }
            }),
        setWrapFileTabs: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setWrapFileTabs, {
                params: {},
                body: { enabled }
            }),
        setEditorPairs: (options) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setEditorPairs, { params: {}, body: options }),
        setEditorFontSize: (size: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setEditorFontSize, {
                params: {},
                body: { size }
            }),
        setFontFamily: (family: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setFontFamily, {
                params: {},
                body: { family }
            }),
        setKbAutoMaintain: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setKbAutoMaintain, {
                params: {},
                body: { enabled }
            }),
        setKbIdleUnload: (minutes: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setKbIdleUnload, {
                params: {},
                body: { minutes }
            }),
        setSmartRetrieval: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setSmartRetrieval, {
                params: {},
                body: { enabled }
            }),
        kbModelStatus: () =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.kbModelStatus, {
                params: {},
                body: undefined
            }),
        installKbModel: (model: string, zipPath?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.installKbModel, {
                params: {},
                body: { model, ...(zipPath ? { zipPath } : {}) }
            }),
        removeKbModel: (model: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.removeKbModel, {
                params: {},
                body: { model }
            }),
        setKbRetrievalConfig: (config: KbRetrievalConfig) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setKbRetrievalConfig, {
                params: {},
                body: config
            }),
        setMemorySettings: (patch: MemorySettingsPatch) =>
            ipcRenderer.invoke(IPC_CHANNELS.settings.setMemorySettings, {
                params: {},
                body: patch
            })
    },
    fonts: {
        list: () => ipcRenderer.invoke(IPC_CHANNELS.fonts.list, { params: {}, body: undefined })
    },
    git: {
        status: () => ipcRenderer.invoke(IPC_CHANNELS.git.status, { params: {}, body: undefined }),
        commit: (message: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.git.commit, { params: {}, body: { message } }),
        log: () => ipcRenderer.invoke(IPC_CHANNELS.git.log, { params: {}, body: undefined }),
        rollback: (hash: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.git.rollback, { params: {}, body: { hash } }),
        currentBranch: (dir: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.git.currentBranch, { params: {}, body: { dir } })
    },
    task: {
        create: (data: CreateTaskDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.create, { params: {}, body: data }),
        update: (id: number, data: UpdateTaskDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.update, {
                params: { id: String(id) },
                body: data
            }),
        delete: (id: number, opts?: { removeWorkdir?: boolean }) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.delete, {
                params: {
                    id: String(id),
                    ...(opts?.removeWorkdir ? { removeWorkdir: '1' } : {})
                },
                body: undefined
            }),
        list: (params?: { status?: TaskStatus; keyword?: string; flowId?: number }) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.list, {
                params: {
                    ...(params?.status ? { status: params.status } : {}),
                    ...(params?.keyword ? { keyword: params.keyword } : {}),
                    ...(params?.flowId ? { flowId: String(params.flowId) } : {})
                },
                body: undefined
            }),
        get: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.get, {
                params: { id: String(id) },
                body: undefined
            }),
        move: (id: number, data: MoveTaskDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.move, {
                params: { id: String(id) },
                body: data
            }),
        upgrade: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.upgrade, {
                params: { id: String(id) },
                body: undefined
            }),
        cancel: (id: number, opts?: { removeWorkdir?: boolean }) =>
            ipcRenderer.invoke(IPC_CHANNELS.task.cancel, {
                params: {
                    id: String(id),
                    ...(opts?.removeWorkdir ? { removeWorkdir: '1' } : {})
                },
                body: undefined
            }),
        stats: () => ipcRenderer.invoke(IPC_CHANNELS.task.stats, { params: {}, body: undefined }),
        workdirs: () =>
            ipcRenderer.invoke(IPC_CHANNELS.task.workdirs, { params: {}, body: undefined })
    },
    todo: {
        create: (data: CreateTodoDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.todo.create, { params: {}, body: data }),
        update: (id: number, data: UpdateTodoDTO) =>
            ipcRenderer.invoke(IPC_CHANNELS.todo.update, {
                params: { id: String(id) },
                body: data
            }),
        delete: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.todo.delete, {
                params: { id: String(id) },
                body: undefined
            }),
        list: (params?: { status?: TodoStatus; keyword?: string }) =>
            ipcRenderer.invoke(IPC_CHANNELS.todo.list, {
                params: {
                    ...(params?.status ? { status: params.status } : {}),
                    ...(params?.keyword ? { keyword: params.keyword } : {})
                },
                body: undefined
            }),
        stats: () => ipcRenderer.invoke(IPC_CHANNELS.todo.stats, { params: {}, body: undefined })
    },
    kb: {
        scan: () => ipcRenderer.invoke(IPC_CHANNELS.kb.scan, { params: {}, body: undefined }),
        overview: (opts?: { offset?: number; limit?: number; refresh?: boolean }) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.overview, {
                params: {
                    ...(opts?.offset !== undefined ? { offset: String(opts.offset) } : {}),
                    ...(opts?.limit !== undefined ? { limit: String(opts.limit) } : {}),
                    ...(opts?.refresh ? { refresh: '1' } : {})
                },
                body: undefined
            }),
        vectorize: (paths: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.vectorize, { params: {}, body: { paths } }),
        search: (
            query: string,
            top?: number,
            mode?: KbSearchMode,
            display?: KbDisplayMode,
            opts?: { rewrite?: boolean; rerank?: boolean }
        ) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.search, {
                params: {
                    query,
                    ...(top ? { top: String(top) } : {}),
                    ...(mode ? { mode } : {}),
                    ...(display ? { display } : {}),
                    ...(opts?.rewrite !== undefined ? { rewrite: opts.rewrite ? '1' : '0' } : {}),
                    ...(opts?.rerank !== undefined ? { rerank: opts.rerank ? '1' : '0' } : {})
                },
                body: undefined
            }),
        click: (filePath: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.click, {
                params: {},
                body: { file_path: filePath }
            }),
        grep: (options: KbGrepOptions) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.grep, { params: {}, body: options }),
        feedback: (input: {
            file_path: string
            event_type: 'click' | 'dwell' | 'skip' | 'helpful' | 'unhelpful'
            dwell_ms?: number
        }) => ipcRenderer.invoke(IPC_CHANNELS.kb.feedback, { params: {}, body: input }),
        similar: (path: string, top?: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.similar, {
                params: { path, ...(top ? { top: String(top) } : {}) },
                body: undefined
            }),
        cleanOrphans: () =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.cleanOrphans, { params: {}, body: {} }),
        clear: (paths?: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.clear, {
                params: {},
                // body 必须为对象（validate 对 undefined 抛「参数必须是对象」）；
                // 空数组表示清空全部（clearKb 内 length === 0 走全清分支）
                body: { paths: paths ?? [] }
            }),
        stats: () => ipcRenderer.invoke(IPC_CHANNELS.kb.stats, { params: {}, body: undefined }),
        convertScan: (opts?: { offset?: number; limit?: number }) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.convertScan, {
                params: {
                    ...(opts?.offset !== undefined ? { offset: String(opts.offset) } : {}),
                    ...(opts?.limit !== undefined ? { limit: String(opts.limit) } : {})
                },
                body: undefined
            }),
        convert: (paths: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.convert, { params: {}, body: { paths } }),
        docLinks: () =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.docLinks, { params: {}, body: undefined }),
        skipped: () => ipcRenderer.invoke(IPC_CHANNELS.kb.skipped, { params: {}, body: undefined }),
        unskip: (paths?: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.kb.unskip, {
                params: {},
                // body 必须为对象（validate 对 undefined 抛「参数必须是对象」）；空数组 = 全部取消
                body: { paths: paths ?? [] }
            }),
        rebuild: () => ipcRenderer.invoke(IPC_CHANNELS.kb.rebuild, { params: {}, body: {} }),
        onProgress: (listener) => {
            const handler = (_event: IpcRendererEvent, event: KbMaintainEvent): void => {
                listener(event)
            }
            ipcRenderer.on(IPC_CHANNELS.kb.progress, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.kb.progress, handler)
        }
    },
    mem: {
        add: (input) => ipcRenderer.invoke(IPC_CHANNELS.mem.add, { params: {}, body: input }),
        update: (id, patch) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.update, {
                params: { id: String(id) },
                body: patch
            }),
        recall: (context, opts) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.recall, {
                params: {
                    context,
                    ...(opts?.top ? { top: String(opts.top) } : {}),
                    ...(opts?.type ? { type: opts.type } : {}),
                    ...(opts?.minImportance ? { minImportance: String(opts.minImportance) } : {}),
                    ...(opts?.sourceId ? { sourceId: opts.sourceId } : {}),
                    ...(opts?.projectKey ? { projectKey: opts.projectKey } : {})
                },
                body: undefined
            }),
        search: (query, opts) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.search, {
                params: {
                    query,
                    ...(opts?.top ? { top: String(opts.top) } : {}),
                    ...(opts?.type ? { type: opts.type } : {}),
                    ...(opts?.projectKey ? { projectKey: opts.projectKey } : {})
                },
                body: undefined
            }),
        list: (filter) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.list, {
                params: {
                    ...(filter?.type ? { type: filter.type } : {}),
                    ...(filter?.status ? { status: filter.status } : {}),
                    ...(filter?.keyword ? { keyword: filter.keyword } : {}),
                    ...(filter?.sourceId ? { sourceId: filter.sourceId } : {}),
                    ...(filter?.projectKey ? { projectKey: filter.projectKey } : {})
                },
                body: undefined
            }),
        get: (id) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.get, {
                params: { id: String(id) },
                body: undefined
            }),
        remove: (id, opts) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.remove, {
                params: { id: String(id) },
                body: { permanent: opts?.permanent === true }
            }),
        resolveLink: (id) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.resolveLink, {
                params: { id: String(id) },
                body: undefined
            }),
        stats: () => ipcRenderer.invoke(IPC_CHANNELS.mem.stats, { params: {}, body: undefined }),
        merge: (threshold) =>
            ipcRenderer.invoke(IPC_CHANNELS.mem.merge, {
                params: threshold ? { threshold: String(threshold) } : {},
                body: undefined
            }),
        cleanup: () => ipcRenderer.invoke(IPC_CHANNELS.mem.cleanup, { params: {}, body: undefined })
    },
    mcp: {
        info: () => ipcRenderer.invoke(IPC_CHANNELS.mcp.info, { params: {}, body: undefined }),
        setEnabled: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.mcp.setEnabled, {
                params: {},
                body: { enabled }
            })
    },
    transfer: {
        status: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.status, { params: {}, body: undefined }),
        start: (port?: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.start, {
                params: {},
                body: port === undefined ? undefined : { port }
            }),
        stop: () => ipcRenderer.invoke(IPC_CHANNELS.transfer.stop, { params: {}, body: undefined }),
        setAddress: (address: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.setAddress, {
                params: {},
                body: { address }
            }),
        rotateToken: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.rotateToken, {
                params: {},
                body: undefined
            }),
        qrcode: (address?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.qrcode, {
                params: address ? { address } : {},
                body: undefined
            }),
        deviceList: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.deviceList, {
                params: {},
                body: undefined
            }),
        deviceUpdate: (id: string, patch: { name?: string; blocked?: boolean }) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.deviceUpdate, {
                params: { id },
                body: patch
            }),
        deviceRemove: (id: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.deviceRemove, {
                params: { id },
                body: undefined
            }),
        messageList: (params) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.messageList, {
                params: {
                    ...(params?.kind ? { kind: params.kind } : {}),
                    ...(params?.limit ? { limit: String(params.limit) } : {}),
                    ...(params?.before ? { before: String(params.before) } : {})
                },
                body: undefined
            }),
        messageSend: (content: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.messageSend, {
                params: {},
                body: { content }
            }),
        messageRemove: (id: number) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.messageRemove, {
                params: { id: String(id) },
                body: undefined
            }),
        messageClear: (kind?: TransferMessageKind) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.messageClear, {
                params: {},
                body: kind ? { kind } : {}
            }),
        clipboardRead: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.clipboardRead, {
                params: {},
                body: undefined
            }),
        clipboardPush: (content?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.clipboardPush, {
                params: {},
                body: content === undefined ? undefined : { content }
            }),
        clipboardWrite: (content: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.clipboardWrite, {
                params: {},
                body: { content }
            }),
        fileList: (direction?: TransferDirection) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.fileList, {
                params: direction ? { direction } : {},
                body: undefined
            }),
        fileAdd: (paths: string[]) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.fileAdd, { params: {}, body: { paths } }),
        filePick: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.filePick, { params: {}, body: undefined }),
        fileRemove: (id: number, deleteDisk?: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.fileRemove, {
                params: { id: String(id) },
                body: { deleteDisk: deleteDisk === true }
            }),
        fileOpen: (id: number, reveal?: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.fileOpen, {
                params: { id: String(id) },
                body: { reveal: reveal === true }
            }),
        settings: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.settingsGet, { params: {}, body: undefined }),
        setSettings: (patch) =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.settingsSet, { params: {}, body: patch }),
        openDir: () =>
            ipcRenderer.invoke(IPC_CHANNELS.transfer.openDir, { params: {}, body: undefined }),
        onEvent: (listener) => {
            const handler = (_event: IpcRendererEvent, payload: TransferEvent): void => {
                listener(payload)
            }
            ipcRenderer.on(IPC_CHANNELS.transfer.event, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.transfer.event, handler)
        }
    },
    browser: {
        getSettings: () =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.getSettings, { params: {}, body: undefined }),
        updateSettings: (patch) =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.updateSettings, { params: {}, body: patch }),
        modelStatus: () =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.modelStatus, { params: {}, body: undefined }),
        installModel: (zipPath?: string) =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.installModel, {
                params: {},
                // 缺省传空对象而非 undefined：与 HTTP 传输一致，走校验后由主进程弹选择框
                body: zipPath === undefined ? {} : { zipPath }
            }),
        removeModel: () =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.removeModel, { params: {}, body: undefined }),
        testModel: (input?: BrowserModelTestInput) =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.testModel, { params: {}, body: input }),
        layaApiInfo: () =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.layaApiInfo, { params: {}, body: undefined }),
        setLayaApiEnabled: (enabled: boolean) =>
            ipcRenderer.invoke(IPC_CHANNELS.browser.setLayaApiEnabled, {
                params: {},
                body: { enabled }
            })
    },
    computer: {
        onActivity: (listener) => {
            const handler = (_event: IpcRendererEvent, activity: ComputerActivity): void => {
                listener(activity)
            }
            ipcRenderer.on(IPC_CHANNELS.computer.activity, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.computer.activity, handler)
        }
    },
    window: {
        minimize: () => ipcRenderer.send(IPC_CHANNELS.window.minimize),
        maximize: () => ipcRenderer.send(IPC_CHANNELS.window.maximize),
        close: () => ipcRenderer.send(IPC_CHANNELS.window.close),
        hideToTray: () => ipcRenderer.send(IPC_CHANNELS.window.hideToTray),
        isMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.window.isMaximized),
        toggleFullscreen: () => ipcRenderer.send(IPC_CHANNELS.window.toggleFullscreen),
        isFullscreen: () => ipcRenderer.invoke(IPC_CHANNELS.window.isFullscreen),
        onFullscreenChange: (listener) => {
            const handler = (_event: IpcRendererEvent, fullscreen: boolean): void => {
                listener(Boolean(fullscreen))
            }
            ipcRenderer.on(IPC_CHANNELS.window.fullscreenChange, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.window.fullscreenChange, handler)
        },
        onMaximizeChange: (listener) => {
            const handler = (_event: IpcRendererEvent, maximized: boolean): void => {
                listener(maximized)
            }
            ipcRenderer.on(IPC_CHANNELS.window.maximizeChange, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.window.maximizeChange, handler)
        },
        onNavigate: (listener) => {
            const handler = (_event: IpcRendererEvent, route: string): void => {
                listener(route)
            }
            ipcRenderer.on(IPC_CHANNELS.window.navigate, handler)
            return () => ipcRenderer.removeListener(IPC_CHANNELS.window.navigate, handler)
        }
    }
}

contextBridge.exposeInMainWorld('electronAPI', electronAPI)
