/**
 * IPC 频道常量
 * 主进程与渲染进程共用，避免魔法字符串
 */

export const IPC_CHANNELS = {
    app: {
        getVersions: 'app:get-versions',
        reportError: 'app:report-error',
        chooseExecutable: 'app:choose-executable',
        chooseAttachment: 'app:choose-attachment',
        chooseDirectory: 'app:choose-directory',
        getClipboardFiles: 'app:get-clipboard-files',
        launchProgram: 'app:launch-program',
        listInstalledPrograms: 'app:list-installed-programs',
        listLaunchPrograms: 'app:list-launch-programs',
        addLaunchProgram: 'app:add-launch-program',
        removeLaunchProgram: 'app:remove-launch-program',
        serverStatus: 'app:server-status',
        localModelRuntime: 'app:local-model-runtime'
    },
    flow: {
        list: 'flow:list',
        create: 'flow:create',
        update: 'flow:update',
        delete: 'flow:delete',
        get: 'flow:get',
        nodeAdd: 'flow:node-add',
        nodeUpdate: 'flow:node-update',
        nodeDelete: 'flow:node-delete',
        nodeMove: 'flow:node-move',
        bindPlugin: 'flow:bind-plugin',
        unbindPlugin: 'flow:unbind-plugin',
        updateBinding: 'flow:update-binding',
        publish: 'flow:publish',
        versionList: 'flow:version-list',
        versionGet: 'flow:version-get',
        versionRollback: 'flow:version-rollback',
        runStart: 'flow:run-start',
        runStop: 'flow:run-stop',
        runDelete: 'flow:run-delete',
        runList: 'flow:run-list',
        runGet: 'flow:run-get',
        export: 'flow:export',
        import: 'flow:import'
    },
    task: {
        create: 'task:create',
        update: 'task:update',
        delete: 'task:delete',
        list: 'task:list',
        get: 'task:get',
        move: 'task:move',
        upgrade: 'task:upgrade',
        cancel: 'task:cancel',
        stats: 'task:stats',
        workdirs: 'task:workdirs'
    },
    todo: {
        create: 'todo:create',
        update: 'todo:update',
        delete: 'todo:delete',
        list: 'todo:list',
        stats: 'todo:stats'
    },
    plugin: {
        list: 'plugin:list',
        enable: 'plugin:enable',
        disable: 'plugin:disable',
        reload: 'plugin:reload',
        // 导入分两段：preview 弹目录选择框解析 manifest 返回权限预览，confirm 按用户授权复制加载
        importPreview: 'plugin:import-preview',
        importConfirm: 'plugin:import-confirm',
        // 插件类型注册表（插件管理页按类型动态分组）
        types: 'plugin:types',
        // 解析插件动态选项（paramsSchema 的 optionsFrom 声明）
        resolveOptions: 'plugin:resolve-options',
        // 内嵌插件页面动作调用（iframe → 渲染层 → 主进程插件实例）
        invoke: 'plugin:invoke',
        // 内嵌插件页面生命周期（打开时拉起后台服务并触发 onPageOpen，关闭时触发 onPageClose）
        pageOpen: 'plugin:page-open',
        pageClose: 'plugin:page-close',
        // 在独立窗口中打开插件页面（仅显示插件内容）
        openWindow: 'plugin:open-window',
        // 内嵌插件页面桥接能力（宿主统一提供：api / storage / files / dialog / clipboard / shell / service / mcp）
        bridge: 'plugin:bridge',
        // 内嵌插件启停（检查依赖 / 拉起服务 / 停止服务）
        grant: 'plugin:grant',
        // 外部插件卸载（停服务 + 删记录 + 删插件目录）
        uninstall: 'plugin:uninstall',
        power: 'plugin:power'
    },
    file: {
        dataDir: 'file:data-dir',
        search: 'file:search',
        list: 'file:list',
        create: 'file:create',
        read: 'file:read',
        probe: 'file:probe',
        write: 'file:write',
        saveImage: 'file:save-image',
        shareMarkdown: 'file:share-markdown',
        open: 'file:open',
        rename: 'file:rename',
        delete: 'file:delete',
        trash: 'file:trash',
        move: 'file:move',
        copyToClipboard: 'file:copy-to-clipboard',
        paste: 'file:paste',
        clipboardPaths: 'file:clipboard-paths',
        checkConflicts: 'file:check-conflicts',
        createTemp: 'file:create-temp',
        saveAs: 'file:save-as',
        // 主进程向渲染进程推送的文件变化事件（webContents.send / HTTP SSE）
        changed: 'file:changed'
    },
    settings: {
        get: 'settings:get',
        setOpenAtLogin: 'settings:set-open-at-login',
        setFileRoot: 'settings:set-file-root',
        resetFileRoot: 'settings:reset-file-root',
        chooseDir: 'settings:choose-dir',
        setVersionControl: 'settings:set-version-control',
        setShowHiddenFiles: 'settings:set-show-hidden-files',
        setAutoSave: 'settings:set-auto-save',
        setWrapFileTabs: 'settings:set-wrap-file-tabs',
        setMotionEnabled: 'settings:set-motion-enabled',
        setEditorFontSize: 'settings:set-editor-font-size',
        setEditorPairs: 'settings:set-editor-pairs',
        setFontFamily: 'settings:set-font-family',
        setKbAutoMaintain: 'settings:set-kb-auto-maintain',
        setKbIdleUnload: 'settings:set-kb-idle-unload',
        setSmartRetrieval: 'settings:set-smart-retrieval',
        kbModelStatus: 'settings:kb-model-status',
        installKbModel: 'settings:install-kb-model',
        removeKbModel: 'settings:remove-kb-model',
        setKbRetrievalConfig: 'settings:set-kb-retrieval-config',
        setMemorySettings: 'settings:set-memory-settings'
    },
    fonts: {
        list: 'fonts:list'
    },
    git: {
        status: 'git:status',
        commit: 'git:commit',
        log: 'git:log',
        rollback: 'git:rollback',
        currentBranch: 'git:current-branch'
    },
    window: {
        minimize: 'window:minimize',
        maximize: 'window:maximize',
        close: 'window:close',
        hideToTray: 'window:hide-to-tray',
        isMaximized: 'window:is-maximized',
        maximizeChange: 'window:maximize-change',
        toggleFullscreen: 'window:toggle-fullscreen',
        isFullscreen: 'window:is-fullscreen',
        fullscreenChange: 'window:fullscreen-change',
        // 主进程 → 渲染进程：托盘菜单请求跳转页面（携带目标路由）
        navigate: 'window:navigate'
    },
    kb: {
        scan: 'kb:scan',
        // 概览：分页文件列表 + 统计（一次扫描同时产出，滚动分页首屏用）
        overview: 'kb:overview',
        vectorize: 'kb:vectorize',
        search: 'kb:search',
        grep: 'kb:grep',
        click: 'kb:click',
        feedback: 'kb:feedback',
        similar: 'kb:similar',
        cleanOrphans: 'kb:clean-orphans',
        clear: 'kb:clear',
        stats: 'kb:stats',
        convertScan: 'kb:convert-scan',
        convert: 'kb:convert',
        docLinks: 'kb:doc-links',
        // 被标记为「跳过」的文件（无法向量化）列表与取消标记
        skipped: 'kb:skipped',
        unskip: 'kb:unskip',
        // 清空索引后按当前规则重新向量化全部文件（规则升级后修复历史索引）
        rebuild: 'kb:rebuild',
        // 主进程向渲染进程推送的知识库自动维护进度事件（webContents.send / HTTP SSE）
        progress: 'kb:progress'
    },
    mem: {
        add: 'mem:add',
        update: 'mem:update',
        recall: 'mem:recall',
        search: 'mem:search',
        list: 'mem:list',
        get: 'mem:get',
        remove: 'mem:remove',
        resolveLink: 'mem:resolve-link',
        stats: 'mem:stats',
        merge: 'mem:merge',
        cleanup: 'mem:cleanup'
    },
    mcp: {
        info: 'mcp:info',
        setEnabled: 'mcp:set-enabled'
    },
    transfer: {
        status: 'transfer:status',
        start: 'transfer:start',
        stop: 'transfer:stop',
        setAddress: 'transfer:set-address',
        rotateToken: 'transfer:rotate-token',
        qrcode: 'transfer:qrcode',
        deviceList: 'transfer:device-list',
        deviceUpdate: 'transfer:device-update',
        deviceRemove: 'transfer:device-remove',
        messageList: 'transfer:message-list',
        messageSend: 'transfer:message-send',
        messageRemove: 'transfer:message-remove',
        messageClear: 'transfer:message-clear',
        clipboardRead: 'transfer:clipboard-read',
        clipboardPush: 'transfer:clipboard-push',
        clipboardWrite: 'transfer:clipboard-write',
        fileList: 'transfer:file-list',
        fileAdd: 'transfer:file-add',
        filePick: 'transfer:file-pick',
        fileRemove: 'transfer:file-remove',
        fileOpen: 'transfer:file-open',
        settingsGet: 'transfer:settings-get',
        settingsSet: 'transfer:settings-set',
        openDir: 'transfer:open-dir',
        // 主进程向渲染进程推送的传输事件（webContents.send / HTTP SSE）
        event: 'transfer:event'
    },
    browser: {
        getSettings: 'browser:get-settings',
        updateSettings: 'browser:update-settings',
        modelStatus: 'browser:model-status',
        installModel: 'browser:install-model',
        removeModel: 'browser:remove-model',
        testModel: 'browser:test-model',
        layaApiInfo: 'browser:laya-api-info',
        setLayaApiEnabled: 'browser:set-laya-api-enabled'
    },
    computer: {
        // 主进程向渲染进程推送的 AI 桌面操作活动状态（webContents.send）
        activity: 'computer:activity'
    }
} as const
