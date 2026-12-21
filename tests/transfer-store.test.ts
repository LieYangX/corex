/**
 * 传输数据读写测试
 *
 * 覆盖：设备登记 / 重命名 / 拉黑 / 移除、消息增量与分页读取、置顶消息不被清空、
 * 文件记录写入 / 状态校正 / 下载留痕 / 计数。每个用例使用全新内存 SQLite。
 */

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import * as store from '../src/main/transfer/store'

/** 迁移 SQL 目录（基于测试文件定位到源码目录） */
const testDir = fileURLToPath(new URL('.', import.meta.url))
const migrationsDir = join(testDir, '../src/main/database/drizzle/migrations')

describe('传输数据读写', () => {
    beforeEach(() => {
        initializeDatabaseConnection(':memory:')
        runMigrations(getNativeDatabase(), migrationsDir)
    })

    afterEach(() => {
        closeDatabaseConnection()
    })

    it('设备首次登记后重复登记刷新名称与最后访问时间', () => {
        const first = store.upsertDevice({
            id: 'device-1',
            name: 'Android 手机',
            ua: 'Mozilla/5.0 (Linux; Android 14)',
            ip: '192.168.1.9'
        })
        expect(first.blocked).toBe(false)
        expect(first.name).toBe('Android 手机')

        const second = store.upsertDevice({
            id: 'device-1',
            name: '我的手机',
            ua: 'Mozilla/5.0 (Linux; Android 14)',
            ip: '192.168.1.10'
        })
        expect(second.name).toBe('我的手机')
        expect(second.lastIp).toBe('192.168.1.10')
        expect(store.listDevices()).toHaveLength(1)
    })

    it('设备可重命名与拉黑，移除后不再返回', () => {
        store.upsertDevice({ id: 'device-1', name: '手机', ua: '', ip: '10.0.0.2' })
        expect(store.updateDevice('device-1', { name: '备用机', blocked: true })).toBe(true)
        const device = store.getDevice('device-1')
        expect(device?.name).toBe('备用机')
        expect(device?.blocked).toBe(true)

        expect(store.removeDevice('device-1')).toBe(true)
        expect(store.getDevice('device-1')).toBeNull()
    })

    it('消息按 id 增量拉取并按类型过滤', () => {
        const first = store.addMessage({
            kind: 'text',
            direction: 'mobile2pc',
            deviceId: 'device-1',
            deviceName: '手机',
            content: '你好'
        })
        store.addMessage({
            kind: 'clipboard',
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            content: '一段剪贴板'
        })

        expect(store.listMessagesSince(0, 100)).toHaveLength(2)
        expect(store.listMessagesSince(first.id, 100)).toHaveLength(1)
        expect(store.listMessagesSince(0, 100, 'clipboard')).toHaveLength(1)
        expect(store.listRecentMessages(10, 0)[0].content).toBe('一段剪贴板')
    })

    it('清空消息时保留置顶消息', () => {
        const pinned = store.addMessage({
            kind: 'text',
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            content: '置顶'
        })
        store.addMessage({
            kind: 'text',
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            content: '普通'
        })
        getNativeDatabase()
            .prepare('UPDATE transfer_messages SET pinned = 1 WHERE id = ?')
            .run(pinned.id)

        expect(store.clearMessages()).toBe(1)
        const rest = store.listRecentMessages(10, 0)
        expect(rest).toHaveLength(1)
        expect(rest[0].content).toBe('置顶')
        expect(store.removeMessage(pinned.id)).toBe(true)
        expect(store.listRecentMessages(10, 0)).toHaveLength(0)
    })

    it('文件记录按方向隔离，下载留痕与状态校正生效', () => {
        const received = store.addFile({
            direction: 'mobile2pc',
            deviceId: 'device-1',
            deviceName: '手机',
            fileName: '合同.pdf',
            absPath: 'C:/data/传输/合同.pdf',
            size: 1024
        })
        const sending = store.addFile({
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            fileName: '报告.docx',
            absPath: 'C:/data/corex/报告.docx',
            size: 2048
        })

        expect(store.listFiles('mobile2pc').map((file) => file.id)).toEqual([received.id])
        expect(store.listFiles('pc2mobile').map((file) => file.id)).toEqual([sending.id])
        expect(store.countFiles('mobile2pc', 'ready')).toBe(1)

        store.markFileDownloaded(sending.id)
        expect(store.getFile(sending.id)?.downloadedAt).toBeTruthy()

        store.updateFileStatus([received.id], 'failed')
        expect(store.getFile(received.id)?.status).toBe('failed')
        expect(store.countFiles('mobile2pc', 'ready')).toBe(0)

        expect(store.removeFile(received.id)).toBe(true)
        expect(store.getFile(received.id)).toBeNull()
    })

    it('统计消息条数', () => {
        expect(store.countMessages()).toBe(0)
        store.addMessage({
            kind: 'text',
            direction: 'pc2mobile',
            deviceId: null,
            deviceName: '电脑',
            content: '一条'
        })
        expect(store.countMessages()).toBe(1)
    })
})
