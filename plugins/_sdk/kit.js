/**
 * 内嵌插件页面 SDK（CoreX Plugin Page Kit）
 *
 * 用法（插件页面内，classic script 引入即可，无需构建）：
 *   <script src="corex-plugin://__sdk__/kit.js"></script>
 *   <script>
 *     kit.ready().then((info) => { ... })
 *     const result = await kit.call('run', { form_id: '327022' })
 *   </script>
 *
 * 通道：iframe ↔ 宿主（渲染层 PluginEmbedView）postMessage，宿主再转发到主进程：
 * - kit.call(action, payload)   → plugin.invoke（插件自己实现的业务动作）
 * - kit.bridge(method, params)  → plugin.bridge（宿主统一能力面，按已授权权限门控）
 *
 * 约定：所有 Promise 在失败时抛出 Error（message 为宿主返回的原因），调用方可直接 try/catch。
 */
;(function (global) {
    'use strict'

    /** 跨帧消息标记（与宿主一致） */
    var FLAG = '__corexPlugin'
    /** 调用超时（毫秒） */
    var DEFAULT_TIMEOUT = 10 * 60 * 1000

    /** 待回执的调用（id → {resolve, reject, timer}） */
    var pending = {}
    /** 自增消息 id */
    var seq = 0
    /** 宿主下发的插件信息（ready 后可用） */
    var info = null
    /** ready 等待队列 */
    var readyQueue = []
    /** 主题变化订阅者 */
    var themeListeners = []

    /**
     * 把主题写到页面根节点（页面 CSS 用 :root[data-theme='dark'] 覆盖令牌）
     *
     * @param {string} theme light / dark
     */
    function applyTheme(theme) {
        if (theme === 'dark' || theme === 'light') {
            document.documentElement.dataset.theme = theme
        }
    }

    /**
     * 发送调用并等待结果
     *
     * @param {object} message 消息体（含 kind）
     * @param {number} timeout 超时毫秒
     * @returns {Promise<unknown>} 宿主回传的 data
     */
    function send(message, timeout) {
        return new Promise(function (resolve, reject) {
            var id = ++seq
            var timer = setTimeout(function () {
                delete pending[id]
                reject(new Error('插件页面调用超时（' + timeout + 'ms）'))
            }, timeout || DEFAULT_TIMEOUT)
            pending[id] = { resolve: resolve, reject: reject, timer: timer }
            message[FLAG] = 1
            message.id = id
            window.parent.postMessage(message, '*')
        })
    }

    /**
     * 接收宿主消息（结果回执 / ready / 主题）
     *
     * @param {MessageEvent} event 消息事件
     */
    function onMessage(event) {
        var data = event.data
        if (!data || data[FLAG] !== 1) {
            return
        }
        if (data.kind === 'result') {
            var task = pending[data.id]
            if (!task) {
                return
            }
            clearTimeout(task.timer)
            delete pending[data.id]
            if (data.ok) {
                task.resolve(data.data)
            } else {
                var error = new Error(data.error || '操作失败')
                // 用户主动取消（弹窗点取消）单独标记，调用方可静默处理
                error.canceled = data.canceled === true
                task.reject(error)
            }
            return
        }
        if (data.kind === 'ready') {
            info = data.plugin || null
            applyTheme(data.theme)
            var queue = readyQueue.splice(0)
            for (var i = 0; i < queue.length; i++) {
                queue[i](info)
            }
            return
        }
        if (data.kind === 'theme') {
            applyTheme(data.theme)
            for (var j = 0; j < themeListeners.length; j++) {
                themeListeners[j](data.theme)
            }
        }
    }

    window.addEventListener('message', onMessage)

    /**
     * 桥接能力调用（失败抛错）
     *
     * @param {string} method 方法名（命名空间.动作）
     * @param {object} params 参数
     * @returns {Promise<unknown>} 宿主返回值
     */
    function bridge(method, params) {
        return send({ kind: 'bridge', method: method, params: params || {} })
    }

    var kit = {
        /** 宿主是否已下发插件信息 */
        get info() {
            return info
        },

        /**
         * 等待宿主初始化（ready 后 resolve 插件信息）
         *
         * @param {number} timeout 超时毫秒
         * @returns {Promise<object|null>} 插件信息
         */
        ready: function (timeout) {
            if (info) {
                return Promise.resolve(info)
            }
            return new Promise(function (resolve, reject) {
                var timer = setTimeout(function () {
                    reject(new Error('宿主未在预期时间内完成初始化'))
                }, timeout || 8000)
                readyQueue.push(function (payload) {
                    clearTimeout(timer)
                    resolve(payload)
                })
            })
        },

        /**
         * 调用插件自己的业务动作（plugin.invoke）
         *
         * @param {string} action 动作名
         * @param {object} payload 参数
         * @param {number} timeout 超时毫秒
         * @returns {Promise<unknown>} 动作返回的 data
         */
        call: function (action, payload, timeout) {
            return send({ kind: 'call', action: action, payload: payload || {} }, timeout)
        },

        /** 通用桥接调用 */
        bridge: bridge,


        /**
         * 插件私有键值存储（需要 storage 权限）
         *
         * 插件自己的设置就存在这里（键名自定，如 settings），宿主不参与插件配置。
         */
        storage: {
            get: function (key) {
                return bridge('storage.get', { key: key })
            },
            set: function (key, value) {
                return bridge('storage.set', { key: key, value: value })
            },
            remove: function (key) {
                return bridge('storage.remove', { key: key })
            },
            keys: function () {
                return bridge('storage.keys', {})
            },
            clear: function () {
                return bridge('storage.clear', {})
            }
        },

        /** 插件私有目录文件读写（需要 fs:read / fs:write / fs:delete） */
        files: {
            read: function (path) {
                return bridge('files.read', { path: path })
            },
            write: function (path, content) {
                return bridge('files.write', { path: path, content: content })
            },
            list: function (path) {
                return bridge('files.list', { path: path })
            },
            exists: function (path) {
                return bridge('files.exists', { path: path })
            },
            mkdir: function (path) {
                return bridge('files.mkdir', { path: path })
            },
            remove: function (path) {
                return bridge('files.remove', { path: path })
            },
            open: function (path) {
                return bridge('files.open', { path: path })
            }
        },

        /**
         * 弹窗：宿主弹窗（open / alert，宿主负责遮罩 / 面板 / 表单渲染与校验）+ 系统文件对话框（需要 dialog 权限）
         *
         * open({ title, description, fields, values, submitText, cancelText }) → Promise<{ values }>，
         * 点取消以 Error('已取消') 拒绝（error.canceled = true）；fields 与插件参数同构
         * （string / number / boolean / select / textarea / password / json / array / map / group），
         * 不传 fields 即纯提示弹窗。
         */
        dialog: {
            open: function (spec) {
                return send({ kind: 'dialog', dialog: spec || {} })
            },
            alert: function (options) {
                var spec = Object.assign({}, options || {})
                spec.cancelText = ''
                return send({ kind: 'dialog', dialog: spec })
            },
            pickFile: function (options) {
                return bridge('dialog.pickFile', options || {})
            },
            pickDirectory: function (options) {
                return bridge('dialog.pickDirectory', options || {})
            },
            saveFile: function (options) {
                return bridge('dialog.saveFile', options || {})
            }
        },

        /** 系统剪贴板（需要 clipboard 权限） */
        clipboard: {
            readText: function () {
                return bridge('clipboard.readText', {})
            },
            writeText: function (text) {
                return bridge('clipboard.writeText', { text: text })
            }
        },

        /** 系统外壳（需要 system 权限） */
        shell: {
            openPath: function (path) {
                return bridge('shell.openPath', { path: path })
            },
            reveal: function (path) {
                return bridge('shell.reveal', { path: path })
            },
            /**
             * 用系统默认浏览器打开外部链接（需要 system 权限，仅 http / https）
             *
             * @param {string} url 链接
             */
            openExternal: function (url) {
                return bridge('shell.openExternal', { url: url })
            }
        },

        /** 插件后台服务控制（activate 未实现时相当于 no-op） */
        service: {
            status: function () {
                return bridge('service.status', {})
            },
            start: function () {
                return bridge('service.start', {})
            },
            stop: function () {
                return bridge('service.stop', {})
            }
        },

        /** AI 工具（MCP）开关 */
        mcp: {
            status: function () {
                return bridge('mcp.status', {})
            },
            setEnabled: function (enabled) {
                return bridge('mcp.setEnabled', { enabled: !!enabled })
            }
        },

        /**
         * 宿主 Toast 提示
         *
         * @param {string} message 文案
         * @param {string} type info / success / warn / error
         */
        notify: function (message, type) {
            return bridge('ui.notify', { message: message, type: type || 'info' })
        },

        /**
         * 写主进程日志（[插件:<key>] 前缀）
         *
         * @param {string} message 文案
         * @param {string} level info / warn / error
         */
        log: function (message, level) {
            return bridge('log.write', { message: message, level: level || 'info' })
        },

        /**
         * 上报页面异常（落主进程日志，便于排查）
         *
         * @param {Error|string} error 异常
         */
        reportError: function (error) {
            var message = error && error.message ? error.message : String(error)
            var stack = error && error.stack ? String(error.stack) : ''
            return bridge('error.report', { message: message, stack: stack }).catch(function () {
                return undefined
            })
        },

        /**
         * 主题订阅（返回取消函数）
         *
         * @param {(theme: string) => void} listener 回调
         * @returns {() => void} 取消订阅
         */
        onThemeChange: function (listener) {
            themeListeners.push(listener)
            return function () {
                var index = themeListeners.indexOf(listener)
                if (index >= 0) {
                    themeListeners.splice(index, 1)
                }
            }
        },

        /** 当前主题 */
        get theme() {
            return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
        }
    }

    // 未捕获异常自动上报主进程日志（宿主侧可见，插件作者不必重复处理）
    window.addEventListener('error', function (event) {
        kit.reportError(event.error || event.message)
    })
    window.addEventListener('unhandledrejection', function (event) {
        kit.reportError(event.reason)
    })

    global.kit = kit
})(window)
