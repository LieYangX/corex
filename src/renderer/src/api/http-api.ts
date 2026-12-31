/**
 * HTTP 传输实现
 * 浏览器中直接打开前端（仅开发环境）时，通过 HTTP 请求主进程的本地 API 服务
 */

import type {
    AddNodeDTO,
    AppSettings,
    AppVersions,
    BindPluginDTO,
    BrowserModelStatus,
    BrowserModelTestInput,
    BrowserModelTestResult,
    BrowserSettings,
    LayaApiInfo,
    CreateFlowDTO,
    CreateTaskDTO,
    ConflictMode,
    CreateTodoDTO,
    ElectronAPI,
    EventBinding,
    FileConflictInfo,
    FileDeleteResult,
    FileTextContent,
    FileProbe,
    FileEntry,
    FileMoveResult,
    Flow,
    FlowDetail,
    FlowNode,
    FlowRun,
    FlowSummary,
    FlowVersionDetail,
    FlowVersionSummary,
    GitStatus,
    GitVersion,
    HomeStats,
    KbDisplayMode,
    KbFile,
    KbLocalModelStatus,
    KbLocalModelsStatus,
    KbRetrievalConfig,
    KbSearchMode,
    KbSearchResult,
    KbSimilarResult,
    KbStats,
    KbVectorizeResult,
    KbConvertPage,
    KbConvertResult,
    KbDocLink,
    KbGrepOptions,
    KbGrepResult,
    KbOverview,
    KbRebuildResult,
    KbSkippedFile,
    KbMaintainEvent,
    AiMemory,
    McpInfo,
    MemoryHit,
    MemoryListFilter,
    MemorySettingsPatch,
    MemorySource,
    MemoryStats,
    MemoryType,
    MoveNodeDTO,
    MoveTaskDTO,
    OperationResult,
    PluginBridgeDTO,
    PluginBridgeResult,
    PluginImportConfirmDTO,
    PluginImportPreview,
    PluginInvokeDTO,
    PluginPermission,
    PluginPowerResult,
    PluginSummary,
    PluginTypeDef,
    PublishFlowDTO,
    ResolvePluginOptionsDTO,
    ReportErrorDTO,
    ServicePortStatus,
    LocalModelRuntimeStatus,
    RollbackDTO,
    RunDetail,
    SaveAsResult,
    StartRunDTO,
    Task,
    TaskDetail,
    TaskStatus,
    TaskWorkdirInfo,
    Todo,
    TodoStats,
    TodoStatus,
    TransferDeviceDTO,
    TransferDirection,
    TransferEvent,
    TransferFileDTO,
    TransferMessageDTO,
    TransferMessageKind,
    TransferSettings,
    TransferStatus,
    UpdateBindingDTO,
    UpdateFlowDTO,
    UpdateNodeDTO,
    UpdateTaskDTO,
    UpdateTodoDTO
} from '@shared/types'
import { HTTP_API_BASE } from '@shared/http'

/**
 * 基于 HTTP 的桌面能力实现
 */
export class HttpApi implements ElectronAPI {
    private readonly base = HTTP_API_BASE

    app = {
        getVersions: (): Promise<AppVersions> => this.request('/api/app/versions'),
        reportError: (dto: ReportErrorDTO): void => {
            // 上报失败不抛错，避免影响主流程
            void this.request<unknown>('/api/app/report-error', {
                method: 'POST',
                body: JSON.stringify(dto)
            }).catch(() => undefined)
        },
        chooseExecutable: (): Promise<string | null> => this.request('/api/app/choose-executable'),
        chooseAttachment: (): Promise<{ canceled: boolean; filePath: string | null }> =>
            this.request('/api/app/choose-attachment', { method: 'POST' }),
        chooseDirectory: (): Promise<{ canceled: boolean; path: string | null }> =>
            this.request('/api/app/choose-directory', { method: 'POST' }),
        getClipboardFiles: (): Promise<string[]> =>
            this.request('/api/app/clipboard-files', { method: 'POST' }),
        launchProgram: (path: string): Promise<{ ok: boolean; error?: string }> =>
            this.request('/api/app/launch-program', {
                method: 'POST',
                body: JSON.stringify({ path })
            }),
        listInstalledPrograms: (): Promise<Array<{ name: string; path: string }>> =>
            this.request('/api/app/list-installed-programs'),
        listLaunchPrograms: (): Promise<Array<{ id: number; name: string; path: string }>> =>
            this.request('/api/app/list-launch-programs'),
        addLaunchProgram: (
            name: string,
            path: string
        ): Promise<{ id: number; name: string; path: string }> =>
            this.request('/api/app/add-launch-program', {
                method: 'POST',
                body: JSON.stringify({ name, path })
            }),
        removeLaunchProgram: (id: number): Promise<boolean> =>
            this.request<unknown>('/api/app/remove-launch-program', {
                method: 'POST',
                body: JSON.stringify({ id })
            }).then(() => true),
        serverStatus: (): Promise<ServicePortStatus[]> => this.request('/api/app/server-status'),
        localModelRuntime: (): Promise<LocalModelRuntimeStatus[]> =>
            this.request('/api/app/local-model-runtime')
    }

    flow = {
        list: (): Promise<FlowSummary[]> => this.request('/api/flow/list'),
        create: (data: CreateFlowDTO): Promise<Flow> =>
            this.request('/api/flow/create', { method: 'POST', body: JSON.stringify(data) }),
        update: (id: number, data: UpdateFlowDTO): Promise<Flow> =>
            this.request(`/api/flow/update/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
        delete: (id: number): Promise<boolean> =>
            this.request<unknown>(`/api/flow/delete/${id}`, { method: 'DELETE' }).then(() => true),
        get: (id: number): Promise<FlowDetail> => this.request(`/api/flow/get/${id}`),
        node: {
            add: (data: AddNodeDTO): Promise<FlowNode> =>
                this.request('/api/flow/node/add', { method: 'POST', body: JSON.stringify(data) }),
            update: (id: number, data: UpdateNodeDTO): Promise<FlowNode> =>
                this.request(`/api/flow/node/update/${id}`, {
                    method: 'PUT',
                    body: JSON.stringify(data)
                }),
            delete: (id: number): Promise<boolean> =>
                this.request<unknown>(`/api/flow/node/delete/${id}`, { method: 'DELETE' }).then(
                    () => true
                ),
            move: (id: number, data: MoveNodeDTO): Promise<boolean> =>
                this.request<unknown>(`/api/flow/node/move/${id}`, {
                    method: 'PUT',
                    body: JSON.stringify(data)
                }).then(() => true)
        },
        event: {
            bindPlugin: (data: BindPluginDTO): Promise<EventBinding> =>
                this.request('/api/flow/event/bind', {
                    method: 'POST',
                    body: JSON.stringify(data)
                }),
            unbindPlugin: (id: number): Promise<boolean> =>
                this.request<unknown>(`/api/flow/event/unbind/${id}`, { method: 'DELETE' }).then(
                    () => true
                ),
            updateBinding: (id: number, data: UpdateBindingDTO): Promise<EventBinding> =>
                this.request(`/api/flow/event/binding/${id}`, {
                    method: 'PUT',
                    body: JSON.stringify(data)
                })
        },
        publish: (id: number, data: PublishFlowDTO): Promise<FlowVersionSummary> =>
            this.request(`/api/flow/publish/${id}`, { method: 'POST', body: JSON.stringify(data) }),
        version: {
            list: (flowId: number): Promise<FlowVersionSummary[]> =>
                this.request(`/api/flow/version/list/${flowId}`),
            get: (id: number): Promise<FlowVersionDetail> =>
                this.request(`/api/flow/version/get/${id}`),
            rollback: (flowId: number, data: RollbackDTO): Promise<FlowDetail> =>
                this.request(`/api/flow/version/rollback/${flowId}`, {
                    method: 'POST',
                    body: JSON.stringify(data)
                })
        },
        run: {
            start: (data: StartRunDTO): Promise<FlowRun> =>
                this.request('/api/flow/run/start', { method: 'POST', body: JSON.stringify(data) }),
            stop: (id: number): Promise<boolean> =>
                this.request<unknown>(`/api/flow/run/stop/${id}`, { method: 'POST' }).then(
                    () => true
                ),
            delete: (id: number): Promise<boolean> =>
                this.request<unknown>(`/api/flow/run/delete/${id}`, { method: 'DELETE' }).then(
                    () => true
                ),
            list: (): Promise<FlowRun[]> => this.request('/api/flow/run/list'),
            get: (id: number): Promise<RunDetail> => this.request(`/api/flow/run/get/${id}`)
        },
        exportFile: (flowId: number): Promise<string | null> =>
            this.request(`/api/flow/export/${flowId}`, { method: 'POST' }),
        importFile: (): Promise<FlowSummary | null> =>
            this.request('/api/flow/import', { method: 'POST' })
    }

    plugin = {
        list: (): Promise<PluginSummary[]> => this.request('/api/plugin/list'),
        types: (): Promise<PluginTypeDef[]> => this.request('/api/plugin/types'),
        enable: (key: string): Promise<PluginSummary> =>
            this.request(`/api/plugin/enable/${key}`, { method: 'POST' }),
        disable: (key: string): Promise<PluginSummary> =>
            this.request(`/api/plugin/disable/${key}`, { method: 'POST' }),
        reload: (key: string): Promise<PluginSummary> =>
            this.request(`/api/plugin/reload/${key}`, { method: 'POST' }),
        importPreview: (): Promise<PluginImportPreview | null> =>
            this.request(`/api/plugin/import-preview`, { method: 'POST' }),
        importConfirm: (data: PluginImportConfirmDTO): Promise<PluginSummary> =>
            this.request(`/api/plugin/import-confirm`, {
                method: 'POST',
                body: JSON.stringify(data)
            }),
        resolveOptions: (
            data: ResolvePluginOptionsDTO
        ): Promise<Array<{ label: string; value: string }>> =>
            this.request(`/api/plugin/resolve-options`, {
                method: 'POST',
                body: JSON.stringify(data)
            }),
        invoke: (data: PluginInvokeDTO): Promise<OperationResult> =>
            this.request(`/api/plugin/invoke`, {
                method: 'POST',
                body: JSON.stringify(data)
            }),
        pageOpen: (key: string): Promise<OperationResult> =>
            this.request(`/api/plugin/page-open/${encodeURIComponent(key)}`, { method: 'POST' }),
        pageClose: (key: string): Promise<OperationResult> =>
            this.request(`/api/plugin/page-close/${encodeURIComponent(key)}`, { method: 'POST' }),
        // 浏览器模式没有 Electron 窗口概念，独立窗口只在桌面端可用
        openWindow: (): Promise<void> =>
            Promise.reject(new Error('浏览器模式下不支持在新窗口打开插件，请改用页签方式')),
        bridge: (data: PluginBridgeDTO): Promise<PluginBridgeResult> =>
            this.request(`/api/plugin/bridge`, {
                method: 'POST',
                body: JSON.stringify(data)
            }),
        grant: (key: string, approved: PluginPermission[]): Promise<PluginSummary> =>
            this.request(`/api/plugin/grant/${encodeURIComponent(key)}`, {
                method: 'POST',
                body: JSON.stringify({ approved })
            }),
        uninstall: (key: string): Promise<void> =>
            this.request(`/api/plugin/uninstall/${encodeURIComponent(key)}`, { method: 'POST' }),
        power: (key: string, on: boolean): Promise<PluginPowerResult> =>
            this.request(`/api/plugin/power`, {
                method: 'POST',
                body: JSON.stringify({ key, on })
            })
    }

    file = {
        dataDir: (): Promise<string> => this.request('/api/file/data-dir'),
        search: (keyword: string): Promise<FileEntry[]> =>
            this.request(`/api/file/search?keyword=${encodeURIComponent(keyword)}`),
        list: (dir?: string): Promise<FileEntry[]> => {
            const query = dir ? `?dir=${encodeURIComponent(dir)}` : ''
            return this.request(`/api/file/list${query}`)
        },
        create: (
            dir: string | undefined,
            name: string,
            isDir: boolean,
            content?: string
        ): Promise<FileEntry> =>
            this.request<FileEntry>('/api/file/create', {
                method: 'POST',
                body: JSON.stringify({ dir, name, isDir, content })
            }),
        read: (path: string): Promise<FileTextContent> =>
            this.request<FileTextContent>(`/api/file/read?path=${encodeURIComponent(path)}`),
        probe: (path: string): Promise<FileProbe | null> =>
            this.request<FileProbe | null>(`/api/file/probe?path=${encodeURIComponent(path)}`),
        write: (
            path: string,
            content: string,
            encoding?: string,
            bom?: boolean,
            expected?: FileTextContent
        ): Promise<boolean> =>
            this.request<boolean>('/api/file/write', {
                method: 'POST',
                body: JSON.stringify({ path, content, encoding, bom, expected })
            }),
        saveImage: (path: string, mime: string, base64: string): Promise<string> =>
            this.request<string>('/api/file/save-image', {
                method: 'POST',
                body: JSON.stringify({ path, mime, base64 })
            }),
        shareMarkdown: (path: string, content?: string): Promise<void> =>
            this.request<unknown>('/api/file/share-markdown', {
                method: 'POST',
                body: JSON.stringify({ path, content })
            }).then(() => undefined),
        open: (path: string, reveal?: boolean): Promise<boolean> =>
            this.request<unknown>('/api/file/open', {
                method: 'POST',
                body: JSON.stringify({ path, reveal })
            }).then(() => true),
        rename: (path: string, newName: string): Promise<boolean> =>
            this.request<unknown>('/api/file/rename', {
                method: 'POST',
                body: JSON.stringify({ path, newName })
            }).then(() => true),
        delete: (paths: string[]): Promise<FileDeleteResult> =>
            this.request<FileDeleteResult>('/api/file/delete', {
                method: 'POST',
                body: JSON.stringify({ paths })
            }),
        trash: (paths: string[]): Promise<FileDeleteResult> =>
            this.request<FileDeleteResult>('/api/file/trash', {
                method: 'POST',
                body: JSON.stringify({ paths })
            }),
        move: (
            paths: string[],
            toDir: string,
            opts?: { onConflict?: ConflictMode }
        ): Promise<FileMoveResult> =>
            this.request<FileMoveResult>('/api/file/move', {
                method: 'POST',
                // onConflict 平铺到 body 顶层（handler 读 body.onConflict，勿嵌套进 opts）
                body: JSON.stringify({ paths, toDir, onConflict: opts?.onConflict })
            }),
        copyToClipboard: (paths: string[]): Promise<boolean> =>
            this.request<boolean>('/api/file/copy-to-clipboard', {
                method: 'POST',
                body: JSON.stringify({ paths })
            }),
        paste: (
            dir: string | undefined,
            sources?: string[],
            opts?: { onConflict?: ConflictMode }
        ): Promise<FileEntry[]> =>
            this.request<FileEntry[]>('/api/file/paste', {
                method: 'POST',
                // onConflict 平铺到 body 顶层（handler 读 body.onConflict，勿嵌套进 opts）
                body: JSON.stringify({
                    dir: dir || undefined,
                    sources,
                    onConflict: opts?.onConflict
                })
            }),
        clipboardPaths: (): Promise<string[]> =>
            this.request<string[]>('/api/file/clipboard-paths'),
        checkConflicts: (paths: string[], toDir: string): Promise<FileConflictInfo[]> =>
            this.request<FileConflictInfo[]>('/api/file/check-conflicts', {
                method: 'POST',
                body: JSON.stringify({ paths, toDir })
            }),
        createTemp: (): Promise<FileEntry> =>
            this.request<FileEntry>('/api/file/create-temp', { method: 'POST' }),
        saveAs: (
            path: string,
            content: string,
            defaultDir?: string,
            suggestedName?: string
        ): Promise<SaveAsResult> =>
            this.request<SaveAsResult>('/api/file/save-as', {
                method: 'POST',
                body: JSON.stringify({ path, content, defaultDir, suggestedName })
            }),
        // 浏览器模式：经 SSE 长连接订阅主进程文件监听事件（仅开发环境 HTTP 服务可用）
        onChange: (listener: (paths: string[]) => void): (() => void) => {
            const source = new EventSource(`${this.base}/api/file/events`)
            const onMessage = (event: MessageEvent<string>): void => {
                try {
                    const payload = JSON.parse(event.data) as { paths: string[] }
                    listener(payload.paths)
                } catch {
                    // 忽略非法载荷，保持订阅不断开
                }
            }
            source.addEventListener('message', onMessage)
            return () => {
                source.removeEventListener('message', onMessage)
                source.close()
            }
        }
    }

    settings = {
        get: (): Promise<AppSettings> => this.request('/api/settings'),
        setOpenAtLogin: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/open-at-login', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setFileRoot: (path: string): Promise<AppSettings> =>
            this.request('/api/settings/file-root', {
                method: 'PUT',
                body: JSON.stringify({ path })
            }),
        resetFileRoot: (): Promise<AppSettings> =>
            this.request('/api/settings/file-root/reset', { method: 'POST' }),
        chooseDir: (): Promise<string | null> =>
            this.request('/api/settings/choose-dir', { method: 'POST' }),
        setVersionControl: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/version-control', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setShowHiddenFiles: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/show-hidden-files', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setAutoSave: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/auto-save', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setMotionEnabled: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/motion-enabled', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setWrapFileTabs: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/wrap-file-tabs', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setEditorPairs: (options: AppSettings['editorPairs']): Promise<AppSettings> =>
            this.request('/api/settings/editor-pairs', {
                method: 'PUT',
                body: JSON.stringify(options)
            }),
        setEditorFontSize: (size: number): Promise<AppSettings> =>
            this.request('/api/settings/editor-font-size', {
                method: 'PUT',
                body: JSON.stringify({ size })
            }),
        setFontFamily: (family: string): Promise<AppSettings> =>
            this.request('/api/settings/font-family', {
                method: 'PUT',
                body: JSON.stringify({ family })
            }),
        setKbAutoMaintain: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/kb-auto-maintain', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        setKbIdleUnload: (minutes: number): Promise<AppSettings> =>
            this.request('/api/settings/kb-idle-unload', {
                method: 'PUT',
                body: JSON.stringify({ minutes })
            }),
        setSmartRetrieval: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/settings/smart-retrieval', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            }),
        kbModelStatus: (): Promise<KbLocalModelsStatus> =>
            this.request('/api/settings/kb-models/status'),
        installKbModel: (
            model: 'rewrite' | 'rerank',
            zipPath?: string
        ): Promise<KbLocalModelStatus> =>
            this.request('/api/settings/kb-models/install', {
                method: 'POST',
                body: JSON.stringify({ model, ...(zipPath ? { zipPath } : {}) })
            }),
        removeKbModel: (model: 'rewrite' | 'rerank'): Promise<KbLocalModelStatus> =>
            this.request('/api/settings/kb-models/remove', {
                method: 'POST',
                body: JSON.stringify({ model })
            }),
        setKbRetrievalConfig: (config: KbRetrievalConfig): Promise<AppSettings> =>
            this.request('/api/settings/kb-retrieval-config', {
                method: 'PUT',
                body: JSON.stringify(config)
            }),
        setMemorySettings: (patch: MemorySettingsPatch): Promise<AppSettings> =>
            this.request('/api/settings/memory-settings', {
                method: 'PUT',
                body: JSON.stringify(patch)
            })
    }

    fonts = {
        list: (): Promise<string[]> => this.request('/api/fonts')
    }

    git = {
        status: (): Promise<GitStatus> => this.request('/api/git/status'),
        commit: (message: string): Promise<GitStatus> =>
            this.request('/api/git/commit', { method: 'POST', body: JSON.stringify({ message }) }),
        log: (): Promise<GitVersion[]> => this.request('/api/git/log'),
        rollback: (hash: string): Promise<GitStatus> =>
            this.request('/api/git/rollback', { method: 'POST', body: JSON.stringify({ hash }) }),
        currentBranch: (dir: string): Promise<string | null> =>
            this.request('/api/git/branch', { method: 'POST', body: JSON.stringify({ dir }) })
    }

    task = {
        create: (data: CreateTaskDTO): Promise<Task> =>
            this.request('/api/task/create', { method: 'POST', body: JSON.stringify(data) }),
        update: (id: number, data: UpdateTaskDTO): Promise<Task> =>
            this.request(`/api/task/update/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
        delete: (id: number, opts?: { removeWorkdir?: boolean }): Promise<boolean> =>
            this.request<unknown>(
                `/api/task/delete/${id}${opts?.removeWorkdir ? '?removeWorkdir=1' : ''}`,
                { method: 'DELETE' }
            ).then(() => true),
        list: (params?: {
            status?: TaskStatus
            keyword?: string
            flowId?: number
        }): Promise<Task[]> => {
            const query = new URLSearchParams()
            if (params?.status) query.set('status', params.status)
            if (params?.keyword) query.set('keyword', params.keyword)
            if (params?.flowId) query.set('flowId', String(params.flowId))
            const qs = query.toString()
            return this.request(`/api/task/list${qs ? `?${qs}` : ''}`)
        },
        get: (id: number): Promise<TaskDetail> => this.request(`/api/task/get/${id}`),
        move: (id: number, data: MoveTaskDTO): Promise<TaskDetail> =>
            this.request(`/api/task/move/${id}`, { method: 'POST', body: JSON.stringify(data) }),
        upgrade: (id: number): Promise<TaskDetail> =>
            this.request(`/api/task/upgrade/${id}`, { method: 'POST' }),
        cancel: (id: number, opts?: { removeWorkdir?: boolean }): Promise<Task> =>
            this.request(`/api/task/cancel/${id}${opts?.removeWorkdir ? '?removeWorkdir=1' : ''}`, {
                method: 'POST'
            }),
        stats: (): Promise<HomeStats> => this.request('/api/task/stats'),
        workdirs: (): Promise<TaskWorkdirInfo[]> => this.request('/api/task/workdirs')
    }

    todo = {
        create: (data: CreateTodoDTO): Promise<Todo> =>
            this.request('/api/todo/create', { method: 'POST', body: JSON.stringify(data) }),
        update: (id: number, data: UpdateTodoDTO): Promise<Todo> =>
            this.request(`/api/todo/update/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
        delete: (id: number): Promise<boolean> =>
            this.request<unknown>(`/api/todo/delete/${id}`, { method: 'DELETE' }).then(() => true),
        list: (params?: { status?: TodoStatus; keyword?: string }): Promise<Todo[]> => {
            const query = new URLSearchParams()
            if (params?.status) query.set('status', params.status)
            if (params?.keyword) query.set('keyword', params.keyword)
            const qs = query.toString()
            return this.request(`/api/todo/list${qs ? `?${qs}` : ''}`)
        },
        stats: (): Promise<TodoStats> => this.request('/api/todo/stats')
    }

    // 浏览器中没有窗口对象，窗口控制为空操作
    window = {
        minimize: (): void => undefined,
        maximize: (): void => undefined,
        close: (): void => undefined,
        hideToTray: (): void => undefined,
        isMaximized: (): Promise<boolean> => Promise.resolve(false),
        onMaximizeChange: (): (() => void) => () => undefined,
        toggleFullscreen: (): void => undefined,
        isFullscreen: (): Promise<boolean> => Promise.resolve(false),
        onFullscreenChange: (): (() => void) => () => undefined,
        onNavigate: (): (() => void) => () => undefined
    }

    kb = {
        scan: (): Promise<KbFile[]> => this.request('/api/kb/scan'),
        overview: (opts?: {
            offset?: number
            limit?: number
            refresh?: boolean
        }): Promise<KbOverview> => {
            const params = new URLSearchParams()
            if (opts?.offset !== undefined) params.set('offset', String(opts.offset))
            if (opts?.limit !== undefined) params.set('limit', String(opts.limit))
            if (opts?.refresh) params.set('refresh', '1')
            const query = params.toString()
            return this.request(`/api/kb/overview${query ? `?${query}` : ''}`)
        },
        vectorize: (paths: string[]): Promise<KbVectorizeResult> =>
            this.request('/api/kb/vectorize', {
                method: 'POST',
                body: JSON.stringify({ paths })
            }),
        search: (
            query: string,
            top?: number,
            mode?: KbSearchMode,
            display?: KbDisplayMode,
            opts?: { rewrite?: boolean; rerank?: boolean }
        ): Promise<KbSearchResult> => {
            const params = new URLSearchParams({ query })
            if (top) params.set('top', String(top))
            if (mode) params.set('mode', mode)
            if (display) params.set('display', display)
            if (opts?.rewrite !== undefined) params.set('rewrite', opts.rewrite ? '1' : '0')
            if (opts?.rerank !== undefined) params.set('rerank', opts.rerank ? '1' : '0')
            return this.request(`/api/kb/search?${params.toString()}`)
        },
        click: (filePath: string): Promise<void> =>
            this.request<unknown>('/api/kb/click', {
                method: 'POST',
                body: JSON.stringify({ file_path: filePath })
            }).then(() => undefined),
        grep: (options: KbGrepOptions): Promise<KbGrepResult> =>
            this.request('/api/kb/grep', {
                method: 'POST',
                body: JSON.stringify(options)
            }),
        similar: (path: string, top?: number): Promise<KbSimilarResult[]> => {
            const params = new URLSearchParams({ path })
            if (top) params.set('top', String(top))
            return this.request(`/api/kb/similar?${params.toString()}`)
        },
        cleanOrphans: (): Promise<number> =>
            this.request('/api/kb/clean-orphans', { method: 'POST', body: '{}' }),
        clear: (paths?: string[]): Promise<number> =>
            this.request<number>('/api/kb/clear', {
                method: 'POST',
                // body 必须为对象（validate 对 undefined 抛「参数必须是对象」）；
                // 空数组表示清空全部（clearKb 内 length === 0 走全清分支）
                body: JSON.stringify({ paths: paths ?? [] })
            }),
        stats: (): Promise<KbStats> => this.request('/api/kb/stats'),
        convertScan: (opts?: { offset?: number; limit?: number }): Promise<KbConvertPage> => {
            const params = new URLSearchParams()
            if (opts?.offset !== undefined) params.set('offset', String(opts.offset))
            if (opts?.limit !== undefined) params.set('limit', String(opts.limit))
            const query = params.toString()
            return this.request(`/api/kb/convert-scan${query ? `?${query}` : ''}`)
        },
        convert: (paths: string[]): Promise<KbConvertResult> =>
            this.request('/api/kb/convert', {
                method: 'POST',
                body: JSON.stringify({ paths })
            }),
        docLinks: (): Promise<KbDocLink[]> => this.request('/api/kb/doc-links'),
        skipped: (): Promise<KbSkippedFile[]> => this.request('/api/kb/skipped'),
        unskip: (paths?: string[]): Promise<number> =>
            this.request<number>('/api/kb/unskip', {
                method: 'POST',
                // body 必须为对象；空数组表示取消全部跳过标记
                body: JSON.stringify({ paths: paths ?? [] })
            }),
        rebuild: (): Promise<KbRebuildResult> =>
            this.request('/api/kb/rebuild', { method: 'POST', body: '{}' }),
        feedback: (input: {
            file_path: string
            event_type: 'click' | 'dwell' | 'skip' | 'helpful' | 'unhelpful'
            dwell_ms?: number
        }): Promise<void> =>
            this.request<unknown>('/api/kb/feedback', {
                method: 'POST',
                body: JSON.stringify(input)
            }).then(() => undefined),
        // 浏览器模式：经 SSE 长连接订阅主进程知识库自动维护进度事件（仅开发环境 HTTP 服务可用）
        onProgress: (listener: (event: KbMaintainEvent) => void): (() => void) => {
            const source = new EventSource(`${this.base}/api/kb/events`)
            const onMessage = (event: MessageEvent<string>): void => {
                try {
                    listener(JSON.parse(event.data) as KbMaintainEvent)
                } catch {
                    // 忽略非法载荷，保持订阅不断开
                }
            }
            source.addEventListener('message', onMessage)
            return () => {
                source.removeEventListener('message', onMessage)
                source.close()
            }
        }
    }

    mem = {
        add: (input: {
            content: string
            type?: MemoryType
            importance?: number
            ttlHours?: number
            source?: MemorySource
            sourceId?: string
            linkPath?: string
            projectKey?: string | null
        }): Promise<AiMemory> =>
            this.request('/api/mem/add', { method: 'POST', body: JSON.stringify(input) }),
        update: (
            id: number,
            patch: {
                content?: string
                type?: MemoryType
                importance?: number
                ttlHours?: number | null
                linkPath?: string | null
                projectKey?: string | null
            }
        ): Promise<AiMemory> =>
            this.request(`/api/mem/update?id=${id}`, {
                method: 'POST',
                body: JSON.stringify(patch)
            }),
        recall: (
            context: string,
            opts?: {
                top?: number
                type?: MemoryType
                minImportance?: number
                sourceId?: string
                projectKey?: string
            }
        ): Promise<MemoryHit[]> => {
            const params = new URLSearchParams({ context })
            if (opts?.top) params.set('top', String(opts.top))
            if (opts?.type) params.set('type', opts.type)
            if (opts?.minImportance) params.set('minImportance', String(opts.minImportance))
            if (opts?.sourceId) params.set('sourceId', opts.sourceId)
            if (opts?.projectKey) params.set('projectKey', opts.projectKey)
            return this.request(`/api/mem/recall?${params.toString()}`)
        },
        search: (
            query: string,
            opts?: { top?: number; type?: MemoryType; projectKey?: string }
        ): Promise<MemoryHit[]> => {
            const params = new URLSearchParams({ query })
            if (opts?.top) params.set('top', String(opts.top))
            if (opts?.type) params.set('type', opts.type)
            if (opts?.projectKey) params.set('projectKey', opts.projectKey)
            return this.request(`/api/mem/search?${params.toString()}`)
        },
        list: (filter?: MemoryListFilter): Promise<AiMemory[]> => {
            const params = new URLSearchParams()
            if (filter?.type) params.set('type', filter.type)
            if (filter?.status) params.set('status', filter.status)
            if (filter?.keyword) params.set('keyword', filter.keyword)
            if (filter?.sourceId) params.set('sourceId', filter.sourceId)
            if (filter?.projectKey) params.set('projectKey', filter.projectKey)
            const qs = params.toString()
            return this.request(`/api/mem/list${qs ? `?${qs}` : ''}`)
        },
        get: (id: number): Promise<AiMemory | null> => this.request(`/api/mem/get?id=${id}`),
        remove: (id: number, opts?: { permanent?: boolean }): Promise<void> =>
            this.request<unknown>(`/api/mem/remove?id=${id}`, {
                method: 'POST',
                body: JSON.stringify({ permanent: opts?.permanent === true })
            }).then(() => undefined),
        resolveLink: (id: number): Promise<{ path: string; content: string } | null> =>
            this.request(`/api/mem/resolve-link?id=${id}`),
        stats: (): Promise<MemoryStats> => this.request('/api/mem/stats'),
        merge: (threshold?: number): Promise<{ merged: number; removed: number }> => {
            const qs = threshold ? `?threshold=${threshold}` : ''
            return this.request(`/api/mem/merge${qs}`, { method: 'POST' })
        },
        cleanup: (): Promise<{ expired: number; lru: number; kept: number }> =>
            this.request('/api/mem/cleanup', { method: 'POST' })
    }

    mcp = {
        info: (): Promise<McpInfo> => this.request('/api/mcp/info'),
        setEnabled: (enabled: boolean): Promise<AppSettings> =>
            this.request('/api/mcp/set-enabled', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            })
    }

    transfer = {
        status: (): Promise<TransferStatus> => this.request('/api/transfer/status'),
        start: (port?: number): Promise<TransferStatus> =>
            this.request('/api/transfer/start', {
                method: 'POST',
                body: JSON.stringify(port === undefined ? {} : { port })
            }),
        stop: (): Promise<TransferStatus> => this.request('/api/transfer/stop', { method: 'POST' }),
        setAddress: (address: string): Promise<TransferStatus> =>
            this.request('/api/transfer/address', {
                method: 'POST',
                body: JSON.stringify({ address })
            }),
        rotateToken: (): Promise<TransferStatus> =>
            this.request('/api/transfer/rotate-token', { method: 'POST' }),
        qrcode: (address?: string): Promise<{ url: string; svg: string }> =>
            this.request(
                `/api/transfer/qrcode${address ? `?address=${encodeURIComponent(address)}` : ''}`
            ),
        deviceList: (): Promise<TransferDeviceDTO[]> => this.request('/api/transfer/device/list'),
        deviceUpdate: (id: string, patch: { name?: string; blocked?: boolean }): Promise<boolean> =>
            this.request(`/api/transfer/device/update/${encodeURIComponent(id)}`, {
                method: 'POST',
                body: JSON.stringify(patch)
            }),
        deviceRemove: (id: string): Promise<boolean> =>
            this.request(`/api/transfer/device/${encodeURIComponent(id)}`, { method: 'DELETE' }),
        messageList: (params?: {
            kind?: TransferMessageKind
            limit?: number
            before?: number
        }): Promise<TransferMessageDTO[]> => {
            const query = new URLSearchParams()
            if (params?.kind) query.set('kind', params.kind)
            if (params?.limit) query.set('limit', String(params.limit))
            if (params?.before) query.set('before', String(params.before))
            const suffix = query.toString()
            return this.request(`/api/transfer/message/list${suffix ? `?${suffix}` : ''}`)
        },
        messageSend: (content: string): Promise<TransferMessageDTO> =>
            this.request('/api/transfer/message/send', {
                method: 'POST',
                body: JSON.stringify({ content })
            }),
        messageRemove: (id: number): Promise<boolean> =>
            this.request(`/api/transfer/message/${id}`, { method: 'DELETE' }),
        messageClear: (kind?: TransferMessageKind): Promise<number> =>
            this.request('/api/transfer/message/clear', {
                method: 'POST',
                body: JSON.stringify(kind ? { kind } : {})
            }),
        clipboardRead: (): Promise<string> => this.request('/api/transfer/clipboard/read'),
        clipboardPush: (content?: string): Promise<TransferMessageDTO> =>
            this.request('/api/transfer/clipboard/push', {
                method: 'POST',
                body: JSON.stringify(content === undefined ? {} : { content })
            }),
        clipboardWrite: (content: string): Promise<boolean> =>
            this.request('/api/transfer/clipboard/write', {
                method: 'POST',
                body: JSON.stringify({ content })
            }),
        fileList: (direction?: TransferDirection): Promise<TransferFileDTO[]> =>
            this.request(`/api/transfer/file/list${direction ? `?direction=${direction}` : ''}`),
        fileAdd: (paths: string[]): Promise<TransferFileDTO[]> =>
            this.request('/api/transfer/file/add', {
                method: 'POST',
                body: JSON.stringify({ paths })
            }),
        filePick: (): Promise<TransferFileDTO[]> =>
            this.request('/api/transfer/file/pick', { method: 'POST' }),
        fileRemove: (id: number, deleteDisk?: boolean): Promise<boolean> =>
            this.request(`/api/transfer/file/remove/${id}`, {
                method: 'POST',
                body: JSON.stringify({ deleteDisk: deleteDisk === true })
            }),
        fileOpen: (id: number, reveal?: boolean): Promise<boolean> =>
            this.request(`/api/transfer/file/open/${id}`, {
                method: 'POST',
                body: JSON.stringify({ reveal: reveal === true })
            }),
        settings: (): Promise<TransferSettings> => this.request('/api/transfer/settings'),
        setSettings: (patch: Partial<TransferSettings>): Promise<TransferSettings> =>
            this.request('/api/transfer/settings', {
                method: 'POST',
                body: JSON.stringify(patch)
            }),
        openDir: (): Promise<boolean> => this.request('/api/transfer/open-dir', { method: 'POST' }),
        // 浏览器模式：经 SSE 长连接订阅主进程传输事件（仅开发环境 HTTP 服务可用）
        onEvent: (listener: (event: TransferEvent) => void): (() => void) => {
            const source = new EventSource(`${this.base}/api/transfer/events`)
            const onMessage = (event: MessageEvent<string>): void => {
                try {
                    listener(JSON.parse(event.data) as TransferEvent)
                } catch {
                    // 忽略非法载荷，保持订阅不断开
                }
            }
            source.addEventListener('message', onMessage)
            return () => {
                source.removeEventListener('message', onMessage)
                source.close()
            }
        }
    }

    browser = {
        getSettings: (): Promise<BrowserSettings> => this.request('/api/browser/settings'),
        updateSettings: (patch: Partial<BrowserSettings>): Promise<BrowserSettings> =>
            this.request('/api/browser/settings', {
                method: 'POST',
                body: JSON.stringify(patch)
            }),
        modelStatus: (): Promise<BrowserModelStatus> => this.request('/api/browser/model/status'),
        installModel: (zipPath?: string): Promise<BrowserModelStatus> =>
            this.request('/api/browser/model/install', {
                method: 'POST',
                body: JSON.stringify(zipPath === undefined ? {} : { zipPath })
            }),
        removeModel: (): Promise<BrowserModelStatus> =>
            this.request('/api/browser/model/remove', { method: 'POST' }),
        testModel: (input?: BrowserModelTestInput): Promise<BrowserModelTestResult> =>
            this.request('/api/browser/model/test', {
                method: 'POST',
                body: JSON.stringify(input ?? {})
            }),
        layaApiInfo: (): Promise<LayaApiInfo> => this.request('/api/browser/laya-api'),
        setLayaApiEnabled: (enabled: boolean): Promise<LayaApiInfo> =>
            this.request('/api/browser/laya-api', {
                method: 'PUT',
                body: JSON.stringify({ enabled })
            })
    }

    // 浏览器直开模式不提供 AI 桌面操作能力，遮罩订阅恒为空实现
    computer = {
        onActivity: (): (() => void) => () => {}
    }

    /**
     * 发起 HTTP 请求并解析 JSON 响应
     *
     * @param path 接口路径
     * @param init 请求配置
     * @returns 响应数据
     */
    private async request<T>(path: string, init?: RequestInit): Promise<T> {
        const response = await fetch(`${this.base}${path}`, {
            headers: { 'Content-Type': 'application/json' },
            ...init
        })
        if (!response.ok) {
            const message = await response.text()
            throw new Error(message || `请求失败：${response.status}`)
        }
        return response.json() as Promise<T>
    }
}
