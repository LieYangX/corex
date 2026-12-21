/** 文件存在状态及 HTTP / IPC 传输回归。 @author xiangwei */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ElectronAPI } from '../src/shared/types'

let tempRoot = ''
const bridge = vi.hoisted(() => ({
    expose: vi.fn(),
    invoke: vi.fn()
}))
vi.mock('electron', () => ({
    app: { isPackaged: false, getAppPath: () => tempRoot },
    contextBridge: { exposeInMainWorld: bridge.expose },
    ipcRenderer: { invoke: bridge.invoke }
}))

import '../src/preload/index'
import { probeFile } from '../src/main/services/file.service'
import { setFileRoot } from '../src/main/services/settings.service'
import { HttpApi } from '../src/renderer/src/api/http-api'

let workspace = ''

beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'corex-file-probe-'))
    workspace = join(tempRoot, 'workspace')
    mkdirSync(workspace)
    setFileRoot(workspace)
    bridge.invoke.mockReset()
})

afterEach(() => {
    vi.unstubAllGlobals()
    expect(tempRoot.startsWith(join(tmpdir(), 'corex-file-probe-'))).toBe(true)
    rmSync(tempRoot, { recursive: true, force: true })
})

describe('文件存在状态', () => {
    it('原父目录仍在时区分存在和删除', async () => {
        const path = join(workspace, 'note.md')
        writeFileSync(path, 'content')
        const before = await probeFile(path)
        expect(before?.present).toBe(true)
        expect(before?.parentId).toBeTruthy()
        rmSync(path)
        expect(await probeFile(path)).toEqual({ present: false, parentId: before?.parentId })
    })

    it('父目录失联或替换时不伪装成原目录', async () => {
        const directory = join(workspace, 'folder')
        const path = join(directory, 'note.md')
        mkdirSync(directory)
        writeFileSync(path, 'content')
        const before = await probeFile(path)
        renameSync(directory, join(workspace, 'moved'))
        expect(await probeFile(path)).toBeNull()
        mkdirSync(directory)
        const after = await probeFile(path)
        expect(after?.present).toBe(false)
        expect(after?.parentId).not.toBe(before?.parentId)
    })

    it('拒绝访问未授权的根目录外路径', async () => {
        await expect(probeFile(join(tempRoot, 'outside.md'))).rejects.toThrow('超出文件管理根目录')
    })

    it('IPC 传递状态并保留 Electron 读取异常的封装', async () => {
        const exposed = bridge.expose.mock.calls.find(([name]) => name === 'electronAPI')
        const api = exposed?.[1] as ElectronAPI
        const path = join(workspace, 'note.md')
        const status = { present: false, parentId: '1:2' }
        bridge.invoke.mockResolvedValueOnce(status)
        await expect(api.file.probe(path)).resolves.toEqual(status)
        expect(bridge.invoke).toHaveBeenCalledWith('file:probe', {
            params: { path },
            body: undefined
        })
        bridge.invoke.mockRejectedValueOnce(
            new Error("Error invoking remote method 'file:read': Error: ENOENT: missing")
        )
        await expect(api.file.read(path)).rejects.toThrow(/file:read.*ENOENT/)
    })

    it('HTTP 传递状态并保留读取失败的 JSON 响应', async () => {
        const path = join(workspace, 'note.md')
        const status = { present: false, parentId: '1:2' }
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce({ ok: true, json: async () => status })
            .mockResolvedValueOnce({
                ok: false,
                status: 500,
                text: async () => '{"error":"ENOENT: no such file or directory"}'
            })
        vi.stubGlobal('fetch', fetchMock)
        const api = new HttpApi()
        await expect(api.file.probe(path)).resolves.toEqual(status)
        expect(fetchMock.mock.calls[0][0]).toContain('/api/file/probe?path=')
        await expect(api.file.read(path)).rejects.toThrow(/"error":"ENOENT/)
    })
})
