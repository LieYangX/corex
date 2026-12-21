import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ exec: vi.fn(), readBuffer: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile: mocks.exec }))
vi.mock('electron', () => ({ clipboard: { readBuffer: mocks.readBuffer } }))
vi.mock('../src/main/utils/app-data-path', () => ({ getAppDataPath: () => '' }))
vi.mock('../src/main/utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('../src/main/services/settings.service', () => ({
    getFileRoot: () => '',
    getSettings: () => ({})
}))

import { readFilesFromClipboard } from '../src/main/services/file.service'

describe.skipIf(process.platform !== 'win32')('Windows 文件剪贴板', () => {
    beforeEach(() => {
        mocks.exec.mockReset()
        mocks.readBuffer.mockReset()
    })

    it('优先读取完整文件列表，不被只含首个路径的旧格式截断', async () => {
        mocks.readBuffer.mockReturnValue(Buffer.from('C:\\one.txt\0', 'utf16le'))
        mocks.exec.mockImplementation((_program, _args, _options, callback) => {
            callback(null, 'C:\\工作\\一.txt\r\nC:\\工作\\二.txt\r\n', '')
        })
        await expect(readFilesFromClipboard()).resolves.toEqual([
            'C:\\工作\\一.txt',
            'C:\\工作\\二.txt'
        ])
        expect(mocks.readBuffer).not.toHaveBeenCalled()
    })

    it('读取失败时上报错误，避免静默只粘贴一部分', async () => {
        mocks.exec.mockImplementation((_program, _args, _options, callback) => {
            callback(new Error('剪贴板被占用'), '', '')
        })
        await expect(readFilesFromClipboard()).rejects.toThrow('剪贴板被占用')
    })
})
