/*
 * CoreX 传输 · 手机端脚本
 *
 * 原生 JS（不引入框架）：手机页只做三件事——传文件、传剪贴板、传文字，
 * 用最少的运行时代价换取弱网下最快的首次打开速度。
 *
 * 剪贴板约束：局域网 HTTP 属不安全上下文，浏览器不提供 navigator.clipboard，
 * 因此「复制」按钮走 execCommand 兜底，手机 → 电脑需要用户手动粘贴后提交。
 */
;(function () {
    'use strict'

    /** 本地存储键 */
    var TOKEN_KEY = 'corex-transfer-token'
    var DEVICE_KEY = 'corex-transfer-device'
    var PIN_KEY = 'corex-transfer-pin'

    /** 访问令牌：首次从 URL 读取后转存本地，并立即把 URL 上的令牌抹掉 */
    var token = readTokenFromUrl()
    /** 设备标识（本机浏览器唯一，用于电脑端识别与拉黑） */
    var deviceId = readDeviceId()
    /** 访问密码（服务端开启校验时使用） */
    var pin = safeGet(PIN_KEY)

    /** 当前浏览目录（相对传输目录根） */
    var browsePath = ''
    /** 当前浏览的根：transfer 传输目录 / files 文件管理根目录 */
    var browseRoot = 'transfer'
    /** 消息增量游标 */
    var lastMessageId = 0
    /** 已渲染的消息 id 集合（避免 SSE 与增量拉取重复插入） */
    var renderedMessages = {}

    /** 剪贴板记录索引（消息 id → 记录，复制按钮据此回取原文） */
    var clipboardById = {}

    /** 最近一次会话信息（连接信息页签展示；状态变化时无需重新请求即可重绘） */
    var sessionInfo = null

    /** 连接状态（顶栏指示灯与连接信息页签共用） */
    var online = false

    /**
     * 页签图标表（mdi 实心，与 PC 端 components/icons.ts 同源路径）。
     * 手机页没有组件体系，静态按钮与动态生成的链接都从这里取图标。
     */
    var TAB_ICONS = {
        link: 'M10.59 13.41c.41.39.41 1.03 0 1.42c-.39.39-1.03.39-1.42 0a5.003 5.003 0 0 1 0-7.07l3.54-3.54a5.003 5.003 0 0 1 7.07 0a5.003 5.003 0 0 1 0 7.07l-1.49 1.49c.01-.82-.12-1.64-.4-2.42l.47-.48a2.98 2.98 0 0 0 0-4.24a2.98 2.98 0 0 0-4.24 0l-3.53 3.53a2.98 2.98 0 0 0 0 4.24m2.82-4.24c.39-.39 1.03-.39 1.42 0a5.003 5.003 0 0 1 0 7.07l-3.54 3.54a5.003 5.003 0 0 1-7.07 0a5.003 5.003 0 0 1 0-7.07l1.49-1.49c-.01.82.12 1.64.4 2.43l-.47.47a2.98 2.98 0 0 0 0 4.24a2.98 2.98 0 0 0 4.24 0l3.53-3.53a2.98 2.98 0 0 0 0-4.24a.973.973 0 0 1 0-1.42',
        folderOpen:
            'M19 20H4a2 2 0 0 1-2-2V6c0-1.11.89-2 2-2h6l2 2h7a2 2 0 0 1 2 2H4v10l2.14-8h17.07l-2.28 8.5c-.23.87-1.01 1.5-1.93 1.5',
        folder: 'M10 4H4c-1.11 0-2 .89-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z',
        clipboard:
            'M17 9H7V7h10m0 6H7v-2h10m-3 6H7v-2h7M12 3a1 1 0 0 1 1 1a1 1 0 0 1-1 1a1 1 0 0 1-1-1a1 1 0 0 1 1-1m7 0h-4.18C14.4 1.84 13.3 1 12 1s-2.4.84-2.82 2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2',
        message:
            'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2M6 9h12v2H6m8 3H6v-2h8m4-4H6V6h12',
        send: 'm2 21l21-9L2 3v7l15 2l-15 2z',
        download: 'M5 20h14v-2H5m14-9h-4V3H9v6H5l7 7z',
        upload: 'M9 16h6v-6h4l-7-7l-7 7h4zm-4 2h14v2H5z',
        laptop: 'M4 6h16v10H4m16 2a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4c-1.11 0-2 .89-2 2v10a2 2 0 0 0 2 2H0v2h24v-2z',
        cellphone:
            'M17 19H7V5h10m0-4H7c-1.11 0-2 .89-2 2v18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2',
        copy: 'M19 21H8V7h11m0-2H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2m-3-4H4a2 2 0 0 0-2 2v14h2V3h12z'
    }

    /**
     * 构造内联图标（按钮用）
     *
     * @param {string} name 图标名（TAB_ICONS 的键）
     * @param {string} cls 附加类名
     * @returns {string} SVG 标记
     */
    function iconSvg(name, cls) {
        return (
            '<svg class="' +
            (cls || 'tab-icon') +
            '" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="' +
            (TAB_ICONS[name] || '') +
            '"/></svg>'
        )
    }

    /** 下载图标（动态生成的下载链接用） */
    var DOWNLOAD_ICON = iconSvg('download', 'btn-icon')

    /** 复制图标（mdi:content-copy） */
    var COPY_ICON = iconSvg('copy', 'btn-icon')

    // ---------------------------------------------------------------------
    // 工具函数
    // ---------------------------------------------------------------------

    /**
     * 从 URL 读取令牌并转存本地（读到后立即抹掉地址栏参数，避免泄漏到历史记录）
     *
     * @returns {string} 令牌
     */
    function readTokenFromUrl() {
        var params = new URLSearchParams(location.search)
        var fromUrl = params.get('t') || ''
        if (fromUrl) {
            safeSet(TOKEN_KEY, fromUrl)
            params.delete('t')
            var query = params.toString()
            history.replaceState(null, '', location.pathname + (query ? '?' + query : ''))
            return fromUrl
        }
        return safeGet(TOKEN_KEY)
    }

    /**
     * 读取设备标识（无则返回空串，交由服务端按 UA + IP 派生并回传）
     *
     * 不在本地生成随机标识：局域网是非安全上下文，取不到 crypto.randomUUID，
     * 而隐私模式 / 应用内浏览器常禁用 localStorage，随机标识存不下又每次重生成，
     * 结果就是每打开一次页面设备列表里就多一台。
     *
     * @returns {string} 设备标识（可能为空串）
     */
    function readDeviceId() {
        return safeGet(DEVICE_KEY)
    }

    /**
     * 读取本地存储（隐私模式下可能抛异常）
     *
     * @param {string} key 键
     * @returns {string} 值
     */
    function safeGet(key) {
        try {
            return localStorage.getItem(key) || ''
        } catch {
            return ''
        }
    }

    /**
     * 写入本地存储
     *
     * @param {string} key 键
     * @param {string} value 值
     */
    function safeSet(key, value) {
        try {
            localStorage.setItem(key, value)
        } catch {
            // 隐私模式下写入失败不影响本次会话使用
        }
    }

    /**
     * 后台刷新失败的统一兜底：只记录控制台，不打断用户当前操作
     *
     * @param {*} error 错误
     */
    function ignoreError(error) {
        console.warn('[corex-transfer]', error)
    }

    /**
     * 拼接鉴权参数（下载与 SSE 由浏览器直接发起，无法带请求头，只能走 query）
     *
     * 返回不带前导 ? 的键值串，由调用方决定用 ? 还是 & 拼接——
     * 早先固定带 ? 拼在已有查询串后面，会把令牌并进上一个参数的值里导致 401。
     *
     * @returns {string} 查询串（如 t=xxx 或 t=xxx&p=yyy）
     */
    function authQuery() {
        var params = new URLSearchParams()
        params.set('t', token)
        if (pin) {
            params.set('p', pin)
        }
        return params.toString()
    }

    /**
     * 构造带鉴权的下载链接
     *
     * @param {string} bizQuery 业务查询串（不含前导 ?，如 id=3）
     * @returns {string} 完整链接
     */
    function downloadUrl(bizQuery) {
        return '/api/download?' + bizQuery + '&' + authQuery()
    }

    /**
     * 发起接口请求
     *
     * @param {string} path 接口路径
     * @param {object} [options] 请求配置（method / body）
     * @returns {Promise<*>} 响应数据
     */
    function api(path, options) {
        var init = options || {}
        var headers = {
            'X-Transfer-Token': token,
            'X-Device-Id': deviceId
        }
        if (pin) {
            headers['X-Transfer-Pin'] = pin
        }
        if (init.body !== undefined) {
            headers['Content-Type'] = 'application/json'
        }
        return fetch(path, {
            method: init.method || 'GET',
            headers: headers,
            body: init.body === undefined ? undefined : JSON.stringify(init.body)
        })
            .then(function (response) {
                return response.json().then(function (payload) {
                    if (response.ok && payload.ok) {
                        return payload.data
                    }
                    var error = new Error(payload.error || '请求失败')
                    error.status = response.status
                    error.code = payload.code || ''
                    throw error
                })
            })
            .catch(function (error) {
                handleRequestError(error)
                throw error
            })
    }

    /**
     * 统一处理请求错误（令牌失效 / 需要密码）
     *
     * @param {Error} error 错误
     */
    function handleRequestError(error) {
        if (error.status === 401) {
            showToast('访问链接已失效，请在电脑上重新扫码', true)
            setOnline(false)
        } else if (error.status === 403 && error.code === 'pin') {
            setGate(true, pin ? '访问密码已变更，请重新输入' : '')
        } else if (error.message) {
            showToast(error.message, true)
        }
    }

    /**
     * 展示浮层提示（底部 Toast）
     *
     * 每个操作成功与否都走这里，用户才有明确反馈；浮层固定在底部，
     * 页面滚到哪都看得见（顶部提示条滚动后会移出视野）。
     *
     * @param {string} text 文本
     * @param {boolean} [isError] 是否错误样式（错误停留更久，便于看清）
     */
    function showToast(text, isError) {
        var node = document.getElementById('toast')
        node.textContent = text
        node.className = 'toast' + (isError ? ' is-error' : '')
        node.hidden = false
        window.clearTimeout(showToast.timer)
        showToast.timer = window.setTimeout(
            function () {
                node.hidden = true
            },
            isError ? 3200 : 1800
        )
    }

    /**
     * 更新连接状态指示
     *
     * @param {boolean} isOnline 是否在线
     */
    function setOnline(isOnline) {
        online = isOnline
        var node = document.getElementById('conn')
        node.className = 'conn ' + (isOnline ? 'is-online' : 'is-offline')
        document.getElementById('conn-text').textContent = isOnline ? '已连接' : '已断开'
        if (sessionInfo) {
            setText('info-status', isOnline ? '已连接' : '已断开')
        }
    }

    /**
     * 转义 HTML（列表渲染防注入）
     *
     * @param {string} text 原始文本
     * @returns {string} 转义后的文本
     */
    function escapeHtml(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
    }

    /**
     * 格式化文件大小
     *
     * @param {number} bytes 字节数
     * @returns {string} 展示文本
     */
    function formatSize(bytes) {
        var value = Number(bytes) || 0
        if (value < 1024) {
            return value + ' B'
        }
        if (value < 1024 * 1024) {
            return (value / 1024).toFixed(1) + ' KB'
        }
        if (value < 1024 * 1024 * 1024) {
            return (value / 1024 / 1024).toFixed(1) + ' MB'
        }
        return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB'
    }

    /**
     * 格式化时间（服务端返回本地时间字符串 YYYY-MM-DD HH:MM:SS）
     *
     * @param {string} text 时间字符串
     * @returns {string} 展示文本
     */
    function formatTime(text) {
        if (!text) {
            return ''
        }
        var date = new Date(String(text).replace(' ', 'T'))
        if (isNaN(date.getTime())) {
            return ''
        }
        var now = new Date()
        var sameDay =
            date.getFullYear() === now.getFullYear() &&
            date.getMonth() === now.getMonth() &&
            date.getDate() === now.getDate()
        var hh = String(date.getHours()).padStart(2, '0')
        var mm = String(date.getMinutes()).padStart(2, '0')
        if (sameDay) {
            return hh + ':' + mm
        }
        return date.getMonth() + 1 + '月' + date.getDate() + '日 ' + hh + ':' + mm
    }

    // ---------------------------------------------------------------------
    // 文件：上传 / 收件 / 浏览
    // ---------------------------------------------------------------------

    /**
     * 渲染上传任务列表项
     *
     * @param {string} name 文件名
     * @returns {HTMLElement} 列表项
     */
    function createUploadItem(name) {
        var item = document.createElement('li')
        item.innerHTML =
            '<div class="file-main">' +
            '<div class="file-name">' +
            escapeHtml(name) +
            '</div>' +
            '<div class="file-meta">等待上传</div>' +
            '<div class="progress"><span style="width:0%"></span></div>' +
            '</div>'
        return item
    }

    /**
     * 上传单个文件（XHR：fetch 无上传进度事件）
     *
     * @param {File} file 文件
     * @param {HTMLElement} item 列表项
     * @returns {Promise<void>} 完成 Promise
     */
    function uploadFile(file, item) {
        var meta = item.querySelector('.file-meta')
        var bar = item.querySelector('.progress span')
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest()
            xhr.open('PUT', '/api/upload?name=' + encodeURIComponent(file.name))
            xhr.setRequestHeader('Content-Type', 'application/octet-stream')
            xhr.setRequestHeader('X-Transfer-Token', token)
            xhr.setRequestHeader('X-Device-Id', deviceId)
            if (pin) {
                xhr.setRequestHeader('X-Transfer-Pin', pin)
            }
            xhr.upload.onprogress = function (event) {
                if (!event.lengthComputable) {
                    return
                }
                var percent = Math.round((event.loaded / event.total) * 100)
                bar.style.width = percent + '%'
                meta.textContent = '上传中 ' + percent + '%'
            }
            xhr.onload = function () {
                if (xhr.status >= 200 && xhr.status < 300) {
                    bar.style.width = '100%'
                    meta.textContent = '已上传 · ' + formatSize(file.size)
                    resolve()
                    return
                }
                var message = '上传失败'
                try {
                    message = JSON.parse(xhr.responseText).error || message
                } catch {
                    // 响应不是 JSON 时保留默认提示
                }
                meta.textContent = message
                reject(new Error(message))
            }
            xhr.onerror = function () {
                meta.textContent = '网络中断'
                reject(new Error('网络中断'))
            }
            xhr.send(file)
        })
    }

    /**
     * 依次上传选中文件（串行，避免手机端并发抢占上行带宽）
     *
     * @param {FileList} files 文件列表
     */
    function handleFilesSelected(files) {
        var list = document.getElementById('upload-list')
        var queue = Array.prototype.slice.call(files)
        var done = 0
        var chain = Promise.resolve()
        queue.forEach(function (file) {
            var item = createUploadItem(file.name)
            list.insertBefore(item, list.firstChild)
            chain = chain.then(function () {
                return uploadFile(file, item).then(
                    function () {
                        done += 1
                    },
                    function () {
                        // 单个失败不阻断后续文件；逐条的失败原因已写在对应条目上
                    }
                )
            })
        })
        // 整批结束后给一次汇总反馈：逐条进度在列表里，整体结果用 Toast 说清
        chain
            .then(function () {
                var failed = queue.length - done
                if (done > 0) {
                    showToast(
                        failed > 0
                            ? '已上传 ' + done + ' 个，' + failed + ' 个失败'
                            : '已上传 ' + done + ' 个文件'
                    )
                } else {
                    showToast('上传失败，请重试', true)
                }
                return loadInbox()
            })
            .catch(ignoreError)
    }

    /**
     * 渲染电脑发来的文件（发件箱）
     */
    function loadInbox() {
        return api('/api/inbox').then(function (files) {
            var list = document.getElementById('inbox-list')
            if (!files.length) {
                list.innerHTML = '<li class="empty">电脑还没有发来文件</li>'
                return
            }
            list.innerHTML = files
                .map(function (file) {
                    return (
                        '<li>' +
                        '<div class="file-main">' +
                        '<div class="file-name">' +
                        escapeHtml(file.fileName) +
                        '</div>' +
                        '<div class="file-meta">' +
                        formatSize(file.size) +
                        (file.downloadedAt ? ' · 已下载' : '') +
                        '</div>' +
                        '</div>' +
                        '<a class="btn sm" href="' +
                        downloadUrl('id=' + file.id) +
                        '">' +
                        DOWNLOAD_ICON +
                        '下载</a>' +
                        '</li>'
                    )
                })
                .join('')
        })
    }

    /**
     * 渲染目录面包屑
     *
     * @param {object} result 浏览结果
     */
    function renderCrumb(result) {
        // 根切换：分段控件高亮当前根（与顶栏页签同一套观感）
        document.querySelectorAll('#root-switch .tab').forEach(function (tab) {
            tab.classList.toggle('is-active', tab.dataset.root === result.root)
        })

        // 路径面包屑只在进入子目录后出现，避免与根切换重复占一行
        var crumb = document.getElementById('crumb')
        var segments = result.path ? result.path.split('/') : []
        if (!segments.length) {
            crumb.hidden = true
            crumb.innerHTML = ''
            return
        }
        var items = [
            {
                label: result.root === 'files' ? '文件管理' : '传输目录',
                path: ''
            }
        ]
        var accumulated = ''
        segments.forEach(function (segment) {
            accumulated = accumulated ? accumulated + '/' + segment : segment
            items.push({ label: segment, path: accumulated })
        })
        crumb.innerHTML = items
            .map(function (item, index) {
                var isCurrent = index === items.length - 1
                return (
                    (index > 0 ? '<span class="crumb-sep">/</span>' : '') +
                    '<button data-path="' +
                    escapeHtml(item.path) +
                    '" data-root="' +
                    result.root +
                    '"' +
                    (isCurrent ? ' class="is-current"' : '') +
                    '>' +
                    escapeHtml(item.label) +
                    '</button>'
                )
            })
            .join('')
        crumb.hidden = false
    }

    /**
     * 渲染目录条目
     *
     * @param {object} result 浏览结果
     */
    function renderBrowse(result) {
        var list = document.getElementById('browse-list')
        if (!result.entries.length) {
            list.innerHTML = '<li class="empty">目录为空</li>'
            return
        }
        list.innerHTML = result.entries
            .map(function (entry) {
                if (entry.isDir) {
                    return (
                        '<li class="dir-item" data-dir="' +
                        escapeHtml(entry.name) +
                        '">' +
                        '<div class="file-main">' +
                        '<div class="file-name">' +
                        escapeHtml(entry.name) +
                        '/</div>' +
                        '</div><span class="file-meta">进入</span></li>'
                    )
                }
                return (
                    '<li>' +
                    '<div class="file-main">' +
                    '<div class="file-name">' +
                    escapeHtml(entry.name) +
                    '</div>' +
                    '<div class="file-meta">' +
                    formatSize(entry.size) +
                    '</div>' +
                    '</div>' +
                    '<a class="btn sm" href="' +
                    downloadUrl(
                        'root=' +
                            result.root +
                            '&path=' +
                            encodeURIComponent((result.path ? result.path + '/' : '') + entry.name)
                    ) +
                    '">' +
                    DOWNLOAD_ICON +
                    '下载</a>' +
                    '</li>'
                )
            })
            .join('')
    }

    /**
     * 加载当前浏览目录
     *
     * @param {string} [path] 相对路径
     * @param {string} [root] 根标识
     */
    function loadBrowse(path, root) {
        if (path !== undefined) {
            browsePath = path
        }
        if (root !== undefined) {
            browseRoot = root
        }
        return api(
            '/api/files?root=' + browseRoot + '&path=' + encodeURIComponent(browsePath)
        ).then(function (result) {
            renderCrumb(result)
            renderBrowse(result)
        })
    }

    // ---------------------------------------------------------------------
    // 剪贴板
    // ---------------------------------------------------------------------

    /**
     * 渲染电脑剪贴板内容
     *
     * @param {string} text 文本
     */
    function renderPcClipboard(text) {
        var node = document.getElementById('pc-clipboard')
        node.textContent = text && text.trim() ? text : '（电脑剪贴板为空）'
    }

    /**
     * 渲染一组剪贴板记录
     *
     * 复制按钮带消息 id 回取原文：两个页签各自只显示自己方向的记录（子集非连续），
     * 用下标映射回总数组很容易错位，直接按 id 查最稳。
     *
     * @param {string} listId 目标列表 id
     * @param {Array} items 记录（新到旧）
     * @param {boolean} showFrom 是否显示来源设备（收到的才需要，自己发出的不必重复写）
     */
    function renderClipHistory(listId, items, showFrom) {
        var list = document.getElementById(listId)
        if (!items.length) {
            list.innerHTML = '<li class="empty">暂无记录</li>'
            return
        }
        list.innerHTML = items
            .map(function (message) {
                var meta =
                    (showFrom ? escapeHtml(message.deviceName || '手机') + ' · ' : '') +
                    formatTime(message.createdAt)
                return (
                    '<li><div class="file-main">' +
                    '<div class="history-text">' +
                    escapeHtml(message.content) +
                    '</div>' +
                    '<div class="file-meta">' +
                    meta +
                    '</div>' +
                    '</div>' +
                    '<button class="btn sm" data-copy-id="' +
                    message.id +
                    '">' +
                    COPY_ICON +
                    '复制</button>' +
                    '</li>'
                )
            })
            .join('')
    }

    /**
     * 加载电脑剪贴板与两个方向的历史
     */
    function loadClipboard() {
        return api('/api/clipboard').then(function (data) {
            renderPcClipboard(data.pc)
            // 新到旧排列；两个页签各取自己方向
            var ordered = data.history.slice().reverse()
            clipboardById = {}
            ordered.forEach(function (message) {
                clipboardById[message.id] = message
            })
            renderClipHistory(
                'clip-history-pc',
                ordered.filter(function (item) {
                    return item.direction === 'pc2mobile'
                }),
                false
            )
            renderClipHistory(
                'clip-history-mobile',
                ordered.filter(function (item) {
                    return item.direction === 'mobile2pc'
                }),
                false
            )
        })
    }

    /**
     * 复制文本到手机剪贴板（不安全上下文下 navigator.clipboard 不可用，用 execCommand 兜底）
     *
     * @param {string} text 文本
     */
    function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(
                function () {
                    showToast('已复制')
                },
                function () {
                    fallbackCopy(text)
                }
            )
            return
        }
        fallbackCopy(text)
    }

    /**
     * execCommand 兜底复制
     *
     * @param {string} text 文本
     */
    function fallbackCopy(text) {
        var area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', 'readonly')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        area.setSelectionRange(0, text.length)
        var ok = false
        try {
            ok = document.execCommand('copy')
        } catch {
            ok = false
        }
        document.body.removeChild(area)
        showToast(ok ? '已复制到手机剪贴板' : '复制失败，请长按文本手动复制', !ok)
    }

    // ---------------------------------------------------------------------
    // 消息
    // ---------------------------------------------------------------------

    /**
     * 追加一条消息到消息流
     *
     * @param {object} message 消息
     */
    function appendMessage(message) {
        if (renderedMessages[message.id]) {
            return
        }
        renderedMessages[message.id] = true
        var list = document.getElementById('message-list')
        var empty = list.querySelector('.empty')
        if (empty) {
            empty.remove()
        }
        var item = document.createElement('li')
        item.className = 'msg' + (message.direction === 'mobile2pc' ? ' is-mine' : '')
        // 正文单独一层：复制按钮从这一层取原文，不受时间行干扰
        item.innerHTML =
            '<span class="msg-text">' +
            escapeHtml(message.content) +
            '</span>' +
            '<span class="msg-foot">' +
            '<span class="time">' +
            formatTime(message.createdAt) +
            '</span>' +
            '<button class="msg-copy" title="复制消息" aria-label="复制消息">' +
            COPY_ICON +
            '</button>' +
            '</span>'
        list.appendChild(item)
        window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })
    }

    /**
     * 拉取消息增量
     */
    function loadMessages() {
        return api('/api/messages?since=' + lastMessageId).then(function (messages) {
            var list = document.getElementById('message-list')
            if (!messages.length && !lastMessageId) {
                list.innerHTML = '<li class="empty">还没有消息，发一条试试</li>'
                return
            }
            messages.forEach(function (message) {
                lastMessageId = Math.max(lastMessageId, message.id)
                appendMessage(message)
            })
        })
    }

    // ---------------------------------------------------------------------
    // 事件订阅与页签
    // ---------------------------------------------------------------------

    /**
     * 订阅服务端事件流（断线由 EventSource 自动重连）
     */
    function subscribeEvents() {
        // EventSource 不能自定义请求头，设备标识只能走 query（服务端据此把连接归属到设备，
        // 否则电脑端永远显示「无设备在线」）
        var deviceParam = deviceId ? '&d=' + encodeURIComponent(deviceId) : ''
        var source = new EventSource('/api/events?' + authQuery() + deviceParam)
        source.addEventListener('open', function () {
            setOnline(true)
        })
        source.addEventListener('error', function () {
            setOnline(false)
        })
        source.addEventListener('message', function (event) {
            var payload
            try {
                payload = JSON.parse(event.data)
            } catch {
                return
            }
            handleEvent(payload)
        })
    }

    /**
     * 处理服务端事件
     *
     * @param {object} payload 事件载荷
     */
    function handleEvent(payload) {
        if (payload.type === 'message') {
            var message = payload.message
            if (message.kind === 'clipboard') {
                if (message.direction === 'pc2mobile') {
                    renderPcClipboard(message.content)
                }
                loadClipboard().catch(ignoreError)
                return
            }
            lastMessageId = Math.max(lastMessageId, message.id)
            appendMessage(message)
            return
        }
        if (payload.type === 'file') {
            loadInbox().catch(ignoreError)
            if (payload.action === 'added') {
                showToast('电脑发来了文件：' + payload.file.fileName)
            }
            return
        }
        if (payload.type === 'progress') {
            // 只关心"从电脑下载到手机"这一向：上传进度已在文件条目上逐条显示，
            // 而下载是浏览器自己发起的导航，页面拿不到进度，靠服务端推送补上
            var progress = payload.progress
            if (progress.direction !== 'pc2mobile') {
                return
            }
            if (progress.done) {
                showToast('下载完成：' + progress.fileName)
                return
            }
            var percent =
                progress.total > 0
                    ? Math.round((progress.received / progress.total) * 100) + '%'
                    : formatSize(progress.received)
            // 持续刷新同一条提示，下载期间一直可见
            showToast('正在下载 ' + progress.fileName + ' ' + percent)
            return
        }
        if (payload.type === 'refresh') {
            loadMessages().catch(ignoreError)
            loadClipboard().catch(ignoreError)
        }
    }

    /**
     * 切换页签
     *
     * @param {string} name 页签名
     */
    function switchTab(name) {
        // 只认顶栏的页签：卡片内的子页签（文件收发 / 剪贴板 / 文字消息 / 根切换）也用 .tab
        // 分段控件样式，不加限定会被这里一并当成页签处理，一切换就把整页内容切没了
        document.querySelectorAll('.app-header .tab').forEach(function (tab) {
            tab.classList.toggle('is-active', tab.dataset.tab === name)
        })
        document.querySelectorAll('.tab-panel').forEach(function (panel) {
            panel.classList.toggle('is-active', panel.id === 'panel-' + name)
        })
        // 各页签内容长度不同，切回顶部避免停在上一页签的滚动位置（看起来像空白）
        window.scrollTo({ top: 0 })
        if (name === 'messages') {
            loadMessages().catch(ignoreError)
        }
        if (name === 'clipboard') {
            loadClipboard().catch(ignoreError)
        }
        if (name === 'files') {
            loadInbox().catch(ignoreError)
            loadBrowse().catch(ignoreError)
        }
    }

    // ---------------------------------------------------------------------
    // 初始化
    // ---------------------------------------------------------------------

    /**
     * 绑定页面事件
     */
    function bindEvents() {
        // 只认顶栏的页签：卡片内的根切换（#root-switch）也用 .tab 分段控件样式，
        // 不加限定会被这里一并当成页签处理，切根时把整页内容一起切没了
        document.querySelectorAll('.app-header .tab').forEach(function (tab) {
            tab.addEventListener('click', function () {
                switchTab(tab.dataset.tab)
            })
        })

        document.getElementById('file-input').addEventListener('change', function (event) {
            if (event.target.files && event.target.files.length) {
                handleFilesSelected(event.target.files)
            }
            event.target.value = ''
        })

        document.getElementById('browse-list').addEventListener('click', function (event) {
            var dirItem = event.target.closest('.dir-item')
            if (!dirItem) {
                return
            }
            var next = browsePath ? browsePath + '/' + dirItem.dataset.dir : dirItem.dataset.dir
            loadBrowse(next).catch(ignoreError)
        })

        // 根切换与面包屑共用一次委托：两者都是「按给定的根 + 路径重新加载」
        document.getElementById('browse-nav').addEventListener('click', function (event) {
            var button = event.target.closest('button')
            if (!button) {
                return
            }
            loadBrowse(button.dataset.path || '', button.dataset.root || browseRoot).catch(
                ignoreError
            )
        })

        document.getElementById('copy-pc').addEventListener('click', function () {
            copyText(document.getElementById('pc-clipboard').textContent)
        })
        document.getElementById('refresh-pc').addEventListener('click', function () {
            loadClipboard()
                .then(function () {
                    showToast('已刷新')
                })
                .catch(ignoreError)
        })
        // 两个页签的记录列表随数据重建，用事件委托统一绑定复制（按消息 id 回取原文）
        document.getElementById('panel-clipboard').addEventListener('click', function (event) {
            var button = event.target.closest('[data-copy-id]')
            if (!button) {
                return
            }
            var item = clipboardById[button.dataset.copyId]
            if (item) {
                copyText(item.content)
            }
        })

        // 剪贴板子页签（电脑 / 手机）
        document.getElementById('clip-switch').addEventListener('click', function (event) {
            var button = event.target.closest('button')
            if (!button) {
                return
            }
            switchClipView(button.dataset.view)
        })

        // 文件收发子页签（收件箱 / 发件箱）
        document.getElementById('file-switch').addEventListener('click', function (event) {
            var button = event.target.closest('button')
            if (!button) {
                return
            }
            switchFileView(button.dataset.view)
        })

        document.getElementById('refresh-info').addEventListener('click', function () {
            refreshSessionInfo(true)
        })

        // 下载是浏览器直接发起的导航（无法拿到结果），点击时先给一次"已开始"的反馈
        document.getElementById('panel-files').addEventListener('click', function (event) {
            if (event.target.closest('a[download], .file-list a[href*="/api/download"]')) {
                showToast('已开始下载')
            }
        })

        // 消息气泡的复制按钮与列表同生共死，用事件委托；原文从气泡文本层取回
        document.getElementById('message-list').addEventListener('click', function (event) {
            var button = event.target.closest('.msg-copy')
            if (!button) {
                return
            }
            var text = button.closest('.msg').querySelector('.msg-text')
            copyText(text ? text.textContent : '')
        })

        document.getElementById('read-clipboard').addEventListener('click', function () {
            if (!navigator.clipboard || !navigator.clipboard.readText) {
                showToast('浏览器不允许直接读取剪贴板，请长按输入框粘贴', true)
                return
            }
            navigator.clipboard.readText().then(
                function (text) {
                    document.getElementById('mobile-clipboard').value = text
                    showToast('已读取剪贴板')
                },
                function () {
                    showToast('读取被拒绝，请长按输入框粘贴', true)
                }
            )
        })

        document.getElementById('send-clipboard').addEventListener('click', function () {
            var area = document.getElementById('mobile-clipboard')
            var content = area.value
            if (!content.trim()) {
                showToast('内容为空', true)
                return
            }
            api('/api/clipboard', { method: 'POST', body: { content: content } })
                .then(function () {
                    area.value = ''
                    showToast('已写入电脑剪贴板')
                    loadClipboard().catch(ignoreError)
                })
                .catch(ignoreError)
        })

        // 消息子视图（消息 / 发送）：容器限定，避免和顶栏页签的 .tab 互相干扰
        document.getElementById('msg-switch').addEventListener('click', function (event) {
            var button = event.target.closest('button')
            if (!button) {
                return
            }
            switchMessageView(button.dataset.view)
        })

        var messageInput = document.getElementById('message-input')
        document.getElementById('send-message').addEventListener('click', function () {
            sendMessage()
        })
        // 多行输入框：Enter 用于换行，Ctrl / Cmd + Enter 发送
        messageInput.addEventListener('keydown', function (event) {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                sendMessage()
            }
        })

        document.getElementById('pin-submit').addEventListener('click', submitPin)
        document.getElementById('pin-input').addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                submitPin()
            }
        })
    }

    /**
     * 设置密码遮罩的显隐与错误提示
     *
     * @param {boolean} visible 是否显示遮罩
     * @param {string} [error] 错误提示（空串表示清除）
     */
    function setGate(visible, error) {
        document.getElementById('gate').hidden = !visible
        var errorNode = document.getElementById('gate-error')
        errorNode.textContent = error || ''
        errorNode.hidden = !error
    }

    /**
     * 提交访问密码：先用一次真实请求校验，成功才进入，失败给出明确提示
     */
    function submitPin() {
        var value = document.getElementById('pin-input').value.replace(/\D/g, '')
        if (value.length !== 6) {
            setGate(true, '请输入 6 位数字密码')
            return
        }
        pin = value
        safeSet(PIN_KEY, pin)
        api('/api/session')
            .then(function (session) {
                applySession(session)
                setGate(false)
                return startData()
            })
            .catch(function (error) {
                if (error.status === 403 && error.code === 'pin') {
                    // 密码错误：清掉本地记录，让用户重新输入
                    pin = ''
                    safeSet(PIN_KEY, '')
                    setGate(true, '访问密码错误，请重新输入')
                    return
                }
                // 其余错误（如令牌失效）由 handleRequestError 统一提示
            })
    }

    /**
     * 应用会话信息（标题与遮罩可见性）
     *
     * @param {object} session 会话信息
     */
    function applySession(session) {
        document.title = session.serverName || 'CoreX 传输'
        // 记下服务端实际使用的设备标识（本地无标识时由服务端派生），后续请求复用
        if (!deviceId && session.deviceId) {
            deviceId = session.deviceId
            safeSet(DEVICE_KEY, deviceId)
        }
        renderSessionInfo(session)
        // 未开启密码，或本地已存过密码（由请求头校验）时直接进入
        setGate(Boolean(session.pinRequired) && !pin)
    }

    /**
     * 渲染「连接信息」页签
     *
     * @param {object} session 会话信息
     */
    function renderSessionInfo(session) {
        sessionInfo = session
        setText('info-server', session.serverName || '—')
        setText('info-device', session.deviceName || deviceId || '未知设备')
        setText('info-url', location.origin)
        setText('info-status', online ? '已连接' : '已断开')
    }

    /**
     * 写入元素文本（元素缺失时静默跳过）
     *
     * @param {string} id 元素 id
     * @param {string} text 文本
     */
    function setText(id, text) {
        var node = document.getElementById(id)
        if (node) {
            node.textContent = text
        }
    }

    /**
     * 重新拉取会话信息刷新「连接信息」页签
     */
    function refreshSessionInfo(notify) {
        api('/api/session')
            .then(function (session) {
                renderSessionInfo(session)
                if (notify) {
                    showToast('已刷新')
                }
            })
            .catch(function (error) {
                showToast('刷新失败，请重试', true)
                ignoreError(error)
            })
    }

    /**
     * 切换文件收发子视图（收件箱 / 发件箱）
     *
     * @param {string} view 视图名（inbox / outbox）
     */
    function switchFileView(view) {
        var target = view === 'outbox' ? 'outbox' : 'inbox'
        document.querySelectorAll('#file-switch .tab').forEach(function (tab) {
            tab.classList.toggle('is-active', tab.dataset.view === target)
        })
        document.getElementById('file-view-inbox').hidden = target !== 'inbox'
        document.getElementById('file-view-outbox').hidden = target !== 'outbox'
    }

    /**
     * 发送文字消息
     */
    function sendMessage() {
        var input = document.getElementById('message-input')
        var content = input.value.trim()
        if (!content) {
            return
        }
        api('/api/messages', { method: 'POST', body: { content: content } })
            .then(function (message) {
                input.value = ''
                lastMessageId = Math.max(lastMessageId, message.id)
                appendMessage(message)
                // 发完停在发送页签（连续发多条更顺），用 Toast 告知结果
                showToast('已发送')
            })
            .catch(ignoreError)
    }

    /**
     * 切换剪贴板子视图（电脑剪贴板 / 手机剪贴板）
     *
     * @param {string} view 视图名（pc / mobile）
     */
    function switchClipView(view) {
        var target = view === 'mobile' ? 'mobile' : 'pc'
        document.querySelectorAll('#clip-switch .tab').forEach(function (tab) {
            tab.classList.toggle('is-active', tab.dataset.view === target)
        })
        document.getElementById('clip-view-pc').hidden = target !== 'pc'
        document.getElementById('clip-view-mobile').hidden = target !== 'mobile'
    }

    /**
     * 切换消息子视图（消息列表 / 发送）
     *
     * @param {string} view 视图名（list / send）
     */
    function switchMessageView(view) {
        var target = view === 'send' ? 'send' : 'list'
        document.querySelectorAll('#msg-switch .tab').forEach(function (tab) {
            tab.classList.toggle('is-active', tab.dataset.view === target)
        })
        document.getElementById('msg-view-send').hidden = target !== 'send'
        document.getElementById('msg-view-list').hidden = target !== 'list'
        if (target === 'send') {
            // 切到发送直接聚焦，少一次点击
            document.getElementById('message-input').focus()
        }
    }

    /**
     * 拉取各页签数据并建立事件订阅
     *
     * @returns {Promise<void>} 完成 Promise
     */
    function startData() {
        return Promise.all([
            loadInbox(),
            loadBrowse('', 'transfer'),
            loadClipboard(),
            loadMessages()
        ])
            .then(function () {
                setOnline(true)
                subscribeEvents()
            })
            .catch(ignoreError)
    }

    /**
     * 页面启动：拉取会话信息与各页签数据，建立事件订阅
     *
     * @returns {Promise<void>} 完成 Promise
     */
    function bootstrap() {
        return api('/api/session')
            .then(function (session) {
                applySession(session)
                return startData()
            })
            .catch(function (error) {
                setOnline(false)
                if (error.status === 403 && error.code === 'pin') {
                    setGate(true, '')
                }
            })
    }

    /**
     * 给所有带 data-icon 的页签按钮补图标
     *
     * 图标集中在 TAB_ICONS 一处维护，静态按钮只写 data-icon 名，
     * 避免每个按钮内联一大段 SVG 把结构淹没。
     */
    function decorateTabIcons() {
        document.querySelectorAll('[data-icon]').forEach(function (node) {
            var name = node.dataset.icon
            if (!TAB_ICONS[name] || node.querySelector('svg')) {
                return
            }
            node.insertAdjacentHTML('afterbegin', iconSvg(name))
        })
    }

    decorateTabIcons()
    bindEvents()
    bootstrap()
})()
