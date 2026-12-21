/**
 * 局域网传输业务服务
 *
 * 持有传输服务状态机（idle / starting / running / error）、设备在线表与事件广播，
 * 桌面侧接口与手机侧 HTTP 接口都只经本模块读写业务，避免两条链路行为分叉。
 *
 * 剪贴板约束：局域网 HTTP 属不安全上下文，手机浏览器无法读写系统剪贴板，
 * 因此手机 → 电脑由用户手动粘贴后提交（本模块直接写入电脑剪贴板），
 * 电脑 → 手机由手机页「一键复制」完成；电脑侧用轮询感知剪贴板变化。
 */

import { existsSync, statSync, unlinkSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, resolve, sep } from 'node:path'
import { BrowserWindow, clipboard, dialog, Notification, shell } from 'electron'
import type {
    TransferDeviceDTO,
    TransferEvent,
    TransferFileDTO,
    TransferMessageDTO,
    TransferSettings,
    TransferState,
    TransferStatus
} from '@shared/types'
import { logger } from '../utils/logger'
import { getTransferDir } from '../utils/app-data-path'
import { getTransferSettings, setTransferSettings } from '../services/settings.service'
import { formatAddressLabel, listLanAddresses } from './network'
import { renderQrSvg } from './qrcode'
import { getTransferToken, isValidTransferToken, rotateTransferToken } from './token'
import {
    listExpiredTransferFiles,
    startTransferServer,
    type TransferMessageInput,
    type TransferServerContext,
    type TransferServerHandle
} from './transfer-server'
import * as store from './store'
import type { TransferRootId } from './paths'

/** 剪贴板轮询间隔（毫秒，Electron 无剪贴板变更事件，只能轮询感知） */
const CLIPBOARD_POLL_MS = 1000

/** 单条剪贴板内容最大长度（字符） */
const CLIPBOARD_MAX_LENGTH = 20000

/** 消息列表单页条数 */
const MESSAGE_PAGE_DEFAULT = 100
const MESSAGE_PAGE_MAX = 500

/** 系统通知正文最大长度（超出截断，Windows 通知区域有限） */
const NOTIFICATION_BODY_MAX = 120

/** 当前服务状态 */
let state: TransferState = 'idle'

/** 开启失败原因 */
let errorMessage = ''

/** 服务句柄（未运行时为 null） */
let handle: TransferServerHandle | null = null

/** 进行中的开启流程（防止重复点击重复监听） */
let starting: Promise<TransferStatus> | null = null

/** 用户选中的二维码地址（空串表示用候选列表第一项） */
let activeAddress = ''

/**
 * 设备在线表（同一设备可能开多个标签页 / 多次重连，故记引用计数）。
 *
 * 同时缓存设备快照：断线发生在应用退出阶段时数据库连接可能已经关闭，
 * 此时再去 store 读设备会抛「database connection is not open」并弹出主进程错误框，
 * 因此下线与列表渲染只用内存快照，不回头查库。
 */
const onlineDevices = new Map<string, { count: number; device: TransferDeviceDTO }>()

/** 事件订阅者（IPC 推送等） */
const listeners = new Set<(event: TransferEvent) => void>()

/** 剪贴板轮询定时器 */
let clipboardTimer: NodeJS.Timeout | null = null

/** 上一次读取到的电脑剪贴板内容（用于变化判定与回推抑制） */
let lastClipboard = ''

/**
 * 构造手机访问链接
 *
 * @param address 局域网地址
 * @param port 端口
 * @returns 含令牌的访问链接
 */
function buildUrl(address: string, port: number): string {
    return `http://${address}:${port}/?t=${getTransferToken()}`
}

/**
 * 广播传输事件（订阅者 + 手机端 SSE）
 *
 * @param event 事件
 */
function emit(event: TransferEvent): void {
    for (const listener of listeners) {
        try {
            listener(event)
        } catch (error: unknown) {
            logger.error('传输事件订阅者处理失败', error)
        }
    }
    handle?.broadcast(event)
}

/**
 * 广播状态事件
 */
function emitState(): void {
    emit({ type: 'state', state, port: handle?.port ?? 0, error: errorMessage })
}

/**
 * 订阅传输事件（返回取消订阅函数）
 *
 * @param listener 事件监听器
 * @returns 取消订阅函数
 */
export function subscribeTransferEvents(listener: (event: TransferEvent) => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

/**
 * 判断路径是否为磁盘上存在的文件
 *
 * @param path 绝对路径
 * @returns 是否为文件
 */
function isFile(path: string): boolean {
    try {
        return statSync(path).isFile()
    } catch {
        return false
    }
}

/**
 * 按磁盘实况校正文件列表：文件已丢失的记录标记为 failed 并从结果中剔除
 *
 * @param rows 记录列表
 * @returns 过滤后的列表
 */
function reconcileFiles(rows: TransferFileDTO[]): TransferFileDTO[] {
    const missing: number[] = []
    const result: TransferFileDTO[] = []
    for (const row of rows) {
        if (row.status === 'failed') {
            continue
        }
        if (!isFile(row.absPath)) {
            missing.push(row.id)
            continue
        }
        result.push({ ...row, exists: true })
    }
    if (missing.length > 0) {
        store.updateFileStatus(missing, 'failed')
    }
    return result
}

/**
 * 获取传输状态快照
 *
 * @returns 状态快照
 */
export function getTransferStatus(): TransferStatus {
    const addresses = listLanAddresses().map((item) => ({
        address: item.address,
        iface: item.iface,
        label: formatAddressLabel(item)
    }))
    const port = handle?.port ?? 0
    const selected = addresses.some((item) => item.address === activeAddress)
        ? activeAddress
        : (addresses[0]?.address ?? '')
    return {
        state,
        port,
        error: errorMessage,
        addresses,
        activeAddress: selected,
        url: state === 'running' && port > 0 && selected ? buildUrl(selected, port) : '',
        onlineDevices: onlineDevices.size,
        stats: {
            received: store.countFiles('mobile2pc', 'ready'),
            sent: store.countFiles('pc2mobile', 'ready'),
            messages: store.countMessages()
        }
    }
}

/**
 * 开始监听电脑剪贴板变化并推送给手机
 *
 * 只在传输运行且开关开启时工作；内容未变化时不产生任何记录。
 */
function startClipboardWatch(): void {
    stopClipboardWatch()
    if (!getTransferSettings().clipboardWatch) {
        return
    }
    lastClipboard = clipboard.readText()
    clipboardTimer = setInterval(() => {
        const current = clipboard.readText()
        if (current === lastClipboard) {
            return
        }
        lastClipboard = current
        if (!current.trim()) {
            return
        }
        // 与上一条剪贴板记录内容相同时不重复落库（用户反复复制同一内容）
        const latest = store.getLatestMessage('clipboard')
        if (latest?.content === current) {
            return
        }
        const message = store.addMessage({
            kind: 'clipboard',
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            content: current.slice(0, CLIPBOARD_MAX_LENGTH)
        })
        emit({ type: 'message', message })
    }, CLIPBOARD_POLL_MS)
}

/**
 * 停止剪贴板监听
 */
function stopClipboardWatch(): void {
    if (clipboardTimer) {
        clearInterval(clipboardTimer)
        clipboardTimer = null
    }
}

/**
 * 清理传输目录中超过保留天数的文件
 */
function cleanExpiredFiles(): void {
    const days = getTransferSettings().autoCleanDays
    if (days <= 0) {
        return
    }
    for (const path of listExpiredTransferFiles(days)) {
        try {
            unlinkSync(path)
        } catch (error: unknown) {
            logger.error(`清理传输文件失败：${path}`, error)
        }
    }
}

/**
 * 开启局域网传输
 *
 * 每次开启都会轮换访问令牌，旧二维码与旧链接立即失效；
 * 端口被占用时自动向后尝试，全部失败时状态置为 error 并返回原因。
 *
 * @param port 可选端口（缺省用设置中的端口）
 * @returns 开启后的状态快照
 */
export function startTransfer(port?: number): Promise<TransferStatus> {
    if (state === 'running' && handle) {
        return Promise.resolve(getTransferStatus())
    }
    if (starting) {
        return starting
    }
    starting = doStartTransfer(port).finally(() => {
        starting = null
    })
    return starting
}

/**
 * 执行开启流程
 *
 * @param port 可选端口
 * @returns 开启后的状态快照
 */
async function doStartTransfer(port?: number): Promise<TransferStatus> {
    state = 'starting'
    errorMessage = ''
    emitState()
    // 每次开启轮换令牌：关闭期间泄漏出去的旧链接不再可用
    rotateTransferToken()
    const settings = getTransferSettings()
    const targetPort = port ?? settings.port
    try {
        handle = await startTransferServer({ port: targetPort, ctx: createContext() })
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        state = 'error'
        errorMessage = `端口 ${targetPort} 监听失败：${message}`
        handle = null
        logger.error('局域网传输开启失败', error)
        emitState()
        return getTransferStatus()
    }
    state = 'running'
    // 实际端口与设置不一致（自动向后尝试）时回写，下次直接命中
    if (handle.port !== settings.port) {
        setTransferSettings({ port: handle.port })
    }
    cleanExpiredFiles()
    startClipboardWatch()
    logger.info(`局域网传输已开启：http://${getTransferStatus().activeAddress}:${handle.port}`)
    emitState()
    return getTransferStatus()
}

/**
 * 关闭局域网传输（断开全部连接）
 *
 * @returns 关闭后的状态快照
 */
export async function stopTransfer(): Promise<TransferStatus> {
    stopClipboardWatch()
    const current = handle
    handle = null
    if (current) {
        await current.close()
    }
    onlineDevices.clear()
    state = 'idle'
    errorMessage = ''
    logger.info('局域网传输已关闭')
    emitState()
    return getTransferStatus()
}

/**
 * 切换二维码使用的局域网地址
 *
 * @param address 局域网地址
 * @returns 状态快照
 */
export function setTransferAddress(address: string): TransferStatus {
    const exists = listLanAddresses().some((item) => item.address === address)
    if (exists) {
        activeAddress = address
        emitState()
    }
    return getTransferStatus()
}

/**
 * 重新生成访问令牌（旧二维码立即失效）
 *
 * @returns 状态快照
 */
export function rotateTransferAccessToken(): TransferStatus {
    rotateTransferToken()
    emitState()
    return getTransferStatus()
}

/**
 * 生成手机访问二维码
 *
 * @param address 可选地址（缺省用当前选中地址）
 * @returns 链接与 SVG 字符串（未运行时均为空串）
 */
export function getTransferQrcode(address?: string): { url: string; svg: string } {
    const status = getTransferStatus()
    const target =
        address && status.addresses.some((item) => item.address === address)
            ? address
            : status.activeAddress
    if (status.state !== 'running' || status.port === 0 || !target) {
        return { url: '', svg: '' }
    }
    const url = buildUrl(target, status.port)
    return { url, svg: renderQrSvg(url) }
}

// ---------------------------------------------------------------------------
// 设备
// ---------------------------------------------------------------------------

/**
 * 列出设备（含在线标记）
 *
 * @returns 设备列表
 */
export function listTransferDevices(): TransferDeviceDTO[] {
    return store.listDevices().map((device) => ({
        ...device,
        online: onlineDevices.has(device.id)
    }))
}

/**
 * 更新设备（重命名 / 拉黑）
 *
 * @param id 设备标识
 * @param patch 更新内容
 * @returns 是否更新成功
 */
export function updateTransferDevice(
    id: string,
    patch: { name?: string; blocked?: boolean }
): boolean {
    const next: { name?: string; blocked?: boolean } = {}
    if (patch.name !== undefined) {
        const name = patch.name.trim()
        if (!name) {
            throw new Error('设备名不能为空')
        }
        next.name = name.slice(0, 40)
    }
    if (patch.blocked !== undefined) {
        next.blocked = patch.blocked
    }
    const updated = store.updateDevice(id, next)
    if (updated && next.blocked) {
        // 拉黑后立即踢下线，在线标记同步清除
        onlineDevices.delete(id)
    }
    const device = store.getDevice(id)
    if (updated && device) {
        emit({
            type: 'device',
            action: 'update',
            device: { ...device, online: onlineDevices.has(id) }
        })
    }
    return updated
}

/**
 * 删除设备记录
 *
 * @param id 设备标识
 * @returns 是否删除成功
 */
export function removeTransferDevice(id: string): boolean {
    onlineDevices.delete(id)
    return store.removeDevice(id)
}

/**
 * 登记设备访问（被拉黑返回 null）
 *
 * @param input 设备访问信息
 * @returns 设备 DTO（被拉黑返回 null）
 */
function touchDevice(input: { id: string; ua: string; ip: string }): TransferDeviceDTO | null {
    const existing = store.getDevice(input.id)
    if (existing?.blocked) {
        return null
    }
    const name = existing?.name ?? inferDeviceName(input.ua)
    const device = store.upsertDevice({ ...input, name })
    return device.blocked ? null : device
}

/**
 * 按 User-Agent 推断设备名
 *
 * @param ua User-Agent
 * @returns 设备名
 */
function inferDeviceName(ua: string): string {
    if (/iphone|ipad|ios/i.test(ua)) {
        return /ipad/i.test(ua) ? 'iPad' : 'iPhone'
    }
    if (/android/i.test(ua)) {
        return 'Android 手机'
    }
    if (/macintosh/i.test(ua)) {
        return 'Mac'
    }
    if (/windows/i.test(ua)) {
        return 'Windows 设备'
    }
    return '未知设备'
}

/**
 * 设备 SSE 上线
 *
 * @param deviceId 设备标识
 */
function markDeviceOnline(device: TransferDeviceDTO): void {
    const entry = onlineDevices.get(device.id)
    if (entry) {
        entry.count += 1
        return
    }
    onlineDevices.set(device.id, { count: 1, device })
    emit({ type: 'device', action: 'online', device: { ...device, online: true } })
}

/**
 * 设备 SSE 下线
 *
 * 只用内存里的设备快照，不查库：连接被强制关闭（关闭传输 / 应用退出）时
 * 数据库可能已关闭，查库会抛错并弹出主进程错误框。
 *
 * @param deviceId 设备标识
 */
function markDeviceOffline(deviceId: string): void {
    const entry = onlineDevices.get(deviceId)
    if (!entry) {
        return
    }
    entry.count -= 1
    if (entry.count > 0) {
        return
    }
    onlineDevices.delete(deviceId)
    emit({ type: 'device', action: 'offline', device: { ...entry.device, online: false } })
}

// ---------------------------------------------------------------------------
// 消息与剪贴板
// ---------------------------------------------------------------------------

/**
 * 分页列出消息（按 id 倒序）
 *
 * @param params 查询参数
 * @returns 消息列表
 */
export function listTransferMessages(params: {
    kind?: 'text' | 'clipboard'
    limit?: number
    before?: number
}): TransferMessageDTO[] {
    const limit = Math.min(Math.max(params.limit ?? MESSAGE_PAGE_DEFAULT, 1), MESSAGE_PAGE_MAX)
    return store.listRecentMessages(limit, params.before ?? 0, params.kind)
}

/**
 * 新增消息并广播
 *
 * @param input 消息内容
 * @returns 消息 DTO
 */
function addMessage(input: TransferMessageInput): TransferMessageDTO {
    const message = store.addMessage(input)
    emit({ type: 'message', message })
    // 手机发来的文字消息弹系统通知：应用不在前台时也能第一时间看到
    if (message.direction === 'mobile2pc' && message.kind === 'text') {
        notifyIncomingMessage(message)
    }
    return message
}

/**
 * 手机来消息时弹系统通知
 *
 * 仅在应用未聚焦时弹：用户正看着窗口时气泡本身就是反馈，再弹通知反而打扰。
 * 点击通知把主窗口带到前台。
 *
 * @param message 收到的消息
 */
function notifyIncomingMessage(message: TransferMessageDTO): void {
    if (!Notification.isSupported()) {
        return
    }
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && !focused.isDestroyed()) {
        return
    }
    const notification = new Notification({
        title: `${message.deviceName || '手机'} 发来消息`,
        body: message.content.slice(0, NOTIFICATION_BODY_MAX)
    })
    notification.on('click', () => {
        const window = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
        if (!window) {
            return
        }
        if (window.isMinimized()) {
            window.restore()
        }
        window.show()
        window.focus()
    })
    notification.show()
}

/**
 * 电脑发送文字消息给手机
 *
 * @param content 消息内容
 * @returns 消息 DTO
 */
export function sendTransferMessage(content: string): TransferMessageDTO {
    const text = content.trim()
    if (!text) {
        throw new Error('消息内容不能为空')
    }
    return addMessage({
        kind: 'text',
        direction: 'pc2mobile',
        deviceId: null,
        deviceName: '电脑',
        content: text.slice(0, CLIPBOARD_MAX_LENGTH)
    })
}

/**
 * 手机剪贴板内容写入电脑剪贴板并广播
 *
 * @param content 剪贴板内容
 * @param device 来源设备
 * @returns 消息 DTO
 */
function submitClipboard(content: string, device: TransferDeviceDTO | null): TransferMessageDTO {
    clipboard.writeText(content)
    // 同步基线，避免剪贴板监听把手机写入的内容再回推给手机
    lastClipboard = content
    return addMessage({
        kind: 'clipboard',
        direction: 'mobile2pc',
        deviceId: device?.id ?? null,
        deviceName: device?.name ?? '手机',
        content
    })
}

/**
 * 读取电脑当前剪贴板文本
 *
 * @returns 剪贴板文本
 */
export function readPcClipboard(): string {
    return clipboard.readText()
}

/**
 * 把文本推送到手机（缺省读取当前剪贴板）
 *
 * @param content 可选文本
 * @returns 消息 DTO
 */
export function pushClipboardToMobile(content?: string): TransferMessageDTO {
    const text = (content ?? clipboard.readText()).slice(0, CLIPBOARD_MAX_LENGTH)
    if (!text.trim()) {
        throw new Error('剪贴板为空，没有可发送的内容')
    }
    lastClipboard = text
    const latest = store.getLatestMessage('clipboard')
    if (latest?.content === text && latest.direction === 'pc2mobile') {
        return latest
    }
    return addMessage({
        kind: 'clipboard',
        direction: 'pc2mobile',
        deviceId: null,
        deviceName: '电脑',
        content: text
    })
}

/**
 * 把文本写入电脑剪贴板
 *
 * @param content 文本
 * @returns 是否写入成功
 */
export function writePcClipboard(content: string): boolean {
    clipboard.writeText(content)
    lastClipboard = content
    return true
}

/**
 * 删除单条消息
 *
 * @param id 消息 id
 * @returns 是否删除成功
 */
export function removeTransferMessage(id: number): boolean {
    const removed = store.removeMessage(id)
    if (removed) {
        emit({ type: 'refresh' })
    }
    return removed
}

/**
 * 清空消息（置顶保留）
 *
 * @param kind 可选类型过滤
 * @returns 删除条数
 */
export function clearTransferMessages(kind?: 'text' | 'clipboard'): number {
    const count = store.clearMessages(kind)
    if (count > 0) {
        emit({ type: 'refresh' })
    }
    return count
}

// ---------------------------------------------------------------------------
// 文件
// ---------------------------------------------------------------------------

/**
 * 列出传输文件（按磁盘实况校正）
 *
 * @param direction 可选方向（缺省返回收件箱 + 发件箱）
 * @returns 文件列表
 */
export function listTransferFiles(direction?: 'mobile2pc' | 'pc2mobile'): TransferFileDTO[] {
    if (direction) {
        return reconcileFiles(store.listFiles(direction))
    }
    return [
        ...reconcileFiles(store.listFiles('mobile2pc')),
        ...reconcileFiles(store.listFiles('pc2mobile'))
    ]
}

/**
 * 把磁盘文件加入发件箱（电脑 → 手机）
 *
 * @param paths 文件绝对路径列表
 * @returns 新增的文件记录
 */
export function addTransferFiles(paths: string[]): TransferFileDTO[] {
    const added: TransferFileDTO[] = []
    for (const path of paths) {
        let size = 0
        try {
            const info = statSync(path)
            if (!info.isFile()) {
                continue
            }
            size = info.size
        } catch {
            // 路径不存在或不可读时跳过
            continue
        }
        const file = store.addFile({
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            fileName: basename(path),
            absPath: resolve(path),
            size
        })
        emit({ type: 'file', action: 'added', file })
        added.push(file)
    }
    if (added.length === 0) {
        throw new Error('没有可发送的文件')
    }
    return added
}

/**
 * 弹系统文件选择框并加入发件箱
 *
 * @returns 新增的文件记录（用户取消返回空数组）
 */
export async function pickTransferFiles(): Promise<TransferFileDTO[]> {
    const result = await dialog.showOpenDialog({
        title: '选择要发送到手机的文件',
        properties: ['openFile', 'multiSelections']
    })
    if (result.canceled || result.filePaths.length === 0) {
        return []
    }
    return addTransferFiles(result.filePaths)
}

/**
 * 移除文件记录（可选同时删除磁盘文件）
 *
 * 删除磁盘文件只允许作用于传输目录内的文件：发件箱条目可能指向
 * 文件管理根目录里的用户文件，误删代价过高，一律只移除记录。
 *
 * @param id 文件 id
 * @param deleteDisk 是否同时删除磁盘文件
 * @returns 是否移除成功
 */
export function removeTransferFile(id: number, deleteDisk = false): boolean {
    const file = store.getFile(id)
    if (!file) {
        return false
    }
    if (deleteDisk && isUnderTransferDir(file.absPath) && existsSync(file.absPath)) {
        unlinkSync(file.absPath)
    }
    const removed = store.removeFile(id)
    if (removed) {
        emit({ type: 'file', action: 'removed', file })
    }
    return removed
}

/**
 * 判断路径是否位于传输目录内
 *
 * @param path 绝对路径
 * @returns 是否位于传输目录内
 */
function isUnderTransferDir(path: string): boolean {
    const dir = resolve(getTransferDir())
    const target = resolve(path)
    return target.startsWith(dir + sep)
}

/**
 * 用系统应用打开文件 / 在文件夹中显示
 *
 * @param id 文件 id
 * @param reveal 是否在文件夹中显示
 * @returns 是否操作成功
 */
export function openTransferFile(id: number, reveal = false): boolean {
    const file = store.getFile(id)
    if (!file || !existsSync(file.absPath)) {
        throw new Error('文件不存在')
    }
    if (reveal) {
        shell.showItemInFolder(file.absPath)
        return true
    }
    void shell.openPath(file.absPath)
    return true
}

/**
 * 在系统文件管理器中打开传输目录
 *
 * @returns 是否打开成功
 */
export function openTransferDir(): boolean {
    void shell.openPath(getTransferDir())
    return true
}

// ---------------------------------------------------------------------------
// 设置与业务上下文
// ---------------------------------------------------------------------------

/**
 * 读取传输设置
 *
 * @returns 传输设置
 */
export function getTransferSettingsSnapshot(): TransferSettings {
    return getTransferSettings()
}

/**
 * 更新传输设置（剪贴板监听开关即时生效）
 *
 * @param patch 设置补丁
 * @returns 更新后的设置
 */
export function updateTransferSettings(patch: Partial<TransferSettings>): TransferSettings {
    const next = setTransferSettings(patch)
    if (state === 'running') {
        startClipboardWatch()
    }
    return next
}

/**
 * 构造手机侧 HTTP 服务的业务上下文
 *
 * @returns 业务上下文
 */
function createContext(): TransferServerContext {
    return {
        isValidToken: (token) => isValidTransferToken(token),
        isPinRequired: () => {
            const settings = getTransferSettings()
            return settings.requirePin && settings.pin.length === 6
        },
        verifyPin: (pin) => {
            const expected = getTransferSettings().pin
            if (expected.length !== pin.length) {
                return false
            }
            let diff = 0
            for (let index = 0; index < expected.length; index++) {
                diff |= expected.charCodeAt(index) ^ pin.charCodeAt(index)
            }
            return diff === 0
        },
        getServerName: () => `CoreX 传输（${hostname()}）`,
        getMaxUploadBytes: () => getTransferSettings().maxUploadMb * 1024 * 1024,
        getAllowedRoots: () => {
            const roots: TransferRootId[] = ['transfer']
            if (getTransferSettings().allowBrowseFileRoot) {
                roots.push('files')
            }
            return roots
        },
        touchDevice,
        markDeviceOnline,
        markDeviceOffline,
        reportProgress: (progress) => emit({ type: 'progress', progress }),
        addMessage,
        submitClipboard,
        registerUpload: (input, device) => {
            const file = store.addFile({
                direction: 'mobile2pc',
                deviceId: device?.id ?? null,
                deviceName: device?.name ?? '手机',
                fileName: input.fileName,
                absPath: input.absPath,
                size: input.size
            })
            emit({ type: 'file', action: 'added', file })
            return file
        },
        markDownloaded: (id) => {
            store.markFileDownloaded(id)
            const file = store.getFile(id)
            if (file) {
                emit({ type: 'file', action: 'downloaded', file: { ...file, exists: true } })
            }
        },
        readPcClipboard,
        listOutbox: () => reconcileFiles(store.listFiles('pc2mobile'))
    }
}

/**
 * 应用启动时的传输服务初始化（autoStart 开启时自动监听）
 */
export function initTransferOnStartup(): void {
    if (!getTransferSettings().autoStart) {
        return
    }
    void startTransfer().catch((error: unknown) => {
        logger.error('传输服务自动开启失败', error)
    })
}
