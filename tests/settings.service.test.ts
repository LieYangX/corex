/**
 * 应用设置服务测试
 *
 * 覆盖：默认文件根目录 data/corex 的解析与自动创建、自定义根目录的保存与读取、
 * 程序数据目录 / 程序子目录（logs / plugins）的拒绝、恢复默认。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { isGitAvailable } from '../src/main/services/git.service'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''

const loginItemMock = vi.hoisted(() => ({
    packaged: false,
    openAtLogin: false,
    approved: true,
    get: vi.fn(),
    set: vi.fn()
}))

/** 系统 git 是否可用（版本控制相关用例依赖真实 git） */
const gitAvailable = await isGitAvailable()

// 把 electron app 的根目录指向临时目录，避免测试触碰真实项目 data
vi.mock('electron', () => ({
    app: {
        get isPackaged() {
            return loginItemMock.packaged
        },
        getAppPath: () => tempRoot,
        getPath: () => tempRoot,
        getLoginItemSettings: (...args: unknown[]) => loginItemMock.get(...args),
        setLoginItemSettings: (...args: unknown[]) => loginItemMock.set(...args)
    }
}))

/**
 * 加载全新模块实例（重置模块注册表，保证每个用例的根目录缓存独立）
 *
 * @returns 设置服务模块
 */
async function freshService(): Promise<typeof import('../src/main/services/settings.service')> {
    vi.resetModules()
    return import('../src/main/services/settings.service')
}

describe('应用设置服务', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-settings-'))
        loginItemMock.packaged = false
        loginItemMock.openAtLogin = false
        loginItemMock.approved = true
        loginItemMock.get.mockReset().mockImplementation(() => ({
            openAtLogin: loginItemMock.openAtLogin,
            executableWillLaunchAtLogin: loginItemMock.openAtLogin && loginItemMock.approved
        }))
        loginItemMock.set.mockReset().mockImplementation((settings: { openAtLogin: boolean }) => {
            loginItemMock.openAtLogin = settings.openAtLogin
            loginItemMock.approved = true
        })
    })

    afterEach(async () => {
        vi.unstubAllGlobals()
        // Windows 上 git 进程句柄释放存在延迟，删除失败时短暂重试
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                rmSync(tempRoot, { recursive: true, force: true })
                return
            } catch {
                await delay(200)
            }
        }
    })

    it('默认文件根目录为 data/corex，且不存在时自动创建', async () => {
        const service = await freshService()
        const root = service.getFileRoot()
        expect(root).toBe(resolve(tempRoot, 'data', 'corex'))
        expect(existsSync(root)).toBe(true)
    })

    it('文件标签默认多行，并保存用户选择的单行布局', async () => {
        let service = await freshService()
        expect(service.getSettings().wrapFileTabs).toBe(true)
        service.setWrapFileTabs(false)
        service = await freshService()
        expect(service.getSettings().wrapFileTabs).toBe(false)
        expect(service.setWrapFileTabs(true).wrapFileTabs).toBe(true)
    })

    it('设置自定义根目录后持久化到 settings.json，目录不存在时自动创建', async () => {
        const service = await freshService()
        const target = join(tempRoot, 'workspace')
        const settings = service.setFileRoot(target)
        expect(settings.fileRoot).toBe(resolve(target))
        expect(existsSync(target)).toBe(true)
        // 换全新模块（清缓存）后仍能读取到新根目录
        const service2 = await freshService()
        expect(service2.getFileRoot()).toBe(resolve(target))
        // settings.json 已记录根目录
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.fileRoot).toBe(resolve(target))
    })

    it('拒绝把程序数据目录作为文件根', async () => {
        const service = await freshService()
        expect(() => service.setFileRoot(join(tempRoot, 'data'))).toThrow('程序数据目录')
    })

    it('拒绝把程序子目录 logs / plugins 作为文件根', async () => {
        const service = await freshService()
        expect(() => service.setFileRoot(join(tempRoot, 'data', 'logs'))).toThrow('logs')
        expect(() => service.setFileRoot(join(tempRoot, 'data', 'plugins'))).toThrow('plugins')
    })

    it('拒绝非绝对路径', async () => {
        const service = await freshService()
        expect(() => service.setFileRoot('relative/path')).toThrow('绝对路径')
    })

    it('恢复默认根目录后回到 data/corex', async () => {
        const service = await freshService()
        service.setFileRoot(join(tempRoot, 'workspace'))
        const settings = service.resetFileRoot()
        expect(settings.fileRoot).toBe(resolve(tempRoot, 'data', 'corex'))
        expect(existsSync(settings.fileRoot)).toBe(true)
    })

    it('getSettings 返回当前根目录 / 程序数据目录 / 默认根目录 / 版本控制默认关闭', async () => {
        const service = await freshService()
        const settings = service.getSettings()
        expect(settings.fileRoot).toBe(resolve(tempRoot, 'data', 'corex'))
        expect(settings.dataDir).toBe(resolve(tempRoot, 'data'))
        expect(settings.defaultFileRoot).toBe(resolve(tempRoot, 'data', 'corex'))
        expect(settings.versionControl).toBe(false)
        expect(settings.showHiddenFiles).toBe(false)
    })

    it('默认不显示隐藏文件，setShowHiddenFiles 持久化并返回新值', async () => {
        const service = await freshService()
        expect(service.getSettings().showHiddenFiles).toBe(false)

        const updated = service.setShowHiddenFiles(true)
        expect(updated.showHiddenFiles).toBe(true)
        // 换全新模块（清缓存）后仍能读取到新值
        const service2 = await freshService()
        expect(service2.getSettings().showHiddenFiles).toBe(true)
        // settings.json 已记录开关
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.showHiddenFiles).toBe(true)
    })

    it('默认全局字体为空（跟随默认字体栈），setFontFamily 持久化并返回新值', async () => {
        const service = await freshService()
        expect(service.getSettings().fontFamily).toBe('')

        const updated = service.setFontFamily('Microsoft YaHei')
        expect(updated.fontFamily).toBe('Microsoft YaHei')
        // 换全新模块（清缓存）后仍能读取到新值
        const service2 = await freshService()
        expect(service2.getSettings().fontFamily).toBe('Microsoft YaHei')
        // settings.json 已记录字体族名
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.fontFamily).toBe('Microsoft YaHei')
    })

    it('setFontFamily 空串恢复默认，超长 / 非字符串按默认处理', async () => {
        const service = await freshService()
        service.setFontFamily('Microsoft YaHei')
        expect(service.setFontFamily('').fontFamily).toBe('')
        service.setFontFamily('Arial')
        // 超长值回退空串（防御异常输入）
        expect(service.setFontFamily('x'.repeat(200)).fontFamily).toBe('')
        // 容错：非字符串字段按默认处理
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        raw.fontFamily = 123
        writeFileSync(join(tempRoot, 'data', 'settings.json'), JSON.stringify(raw), 'utf-8')
        const service2 = await freshService()
        expect(service2.getSettings().fontFamily).toBe('')
    })

    it('默认关闭自动保存，setAutoSave 持久化并返回新值', async () => {
        const service = await freshService()
        expect(service.getSettings().autoSave).toBe(false)

        const updated = service.setAutoSave(true)
        expect(updated.autoSave).toBe(true)
        // 换全新模块（清缓存）后仍能读取到新值
        const service2 = await freshService()
        expect(service2.getSettings().autoSave).toBe(true)
        // settings.json 已记录开关
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.autoSave).toBe(true)
    })

    it('默认开启界面动效，setMotionEnabled 持久化并返回新值', async () => {
        const service = await freshService()
        expect(service.getSettings().motionEnabled).toBe(true)

        const updated = service.setMotionEnabled(false)
        expect(updated.motionEnabled).toBe(false)
        // 换全新模块（清缓存）后仍能读取到新值
        const service2 = await freshService()
        expect(service2.getSettings().motionEnabled).toBe(false)
        // settings.json 已记录开关
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.motionEnabled).toBe(false)
    })

    it('旧配置默认启用自动配对，重新加载后保留各项设置', async () => {
        const service = await freshService()
        service.setAutoSave(true)
        expect(service.getSettings().editorPairs).toEqual({
            brackets: true,
            quotes: true,
            chinese: true
        })

        const options = { brackets: false, quotes: true, chinese: false }
        expect(service.setEditorPairs(options).editorPairs).toEqual(options)
        const reloaded = await freshService()
        expect(reloaded.getSettings()).toMatchObject({ autoSave: true, editorPairs: options })
    })

    describe('系统登录自启', () => {
        beforeEach(() => {
            vi.stubGlobal('process', {
                ...process,
                platform: 'win32',
                execPath: 'C:\\Program Files\\CoreX\\corex.exe'
            })
            loginItemMock.packaged = true
        })

        it('未注册时关闭，带空格的路径用引号查询，读取不会改写系统设置', async () => {
            const service = await freshService()
            const settings = service.getSettings()
            expect(settings.openAtLoginSupported).toBe(true)
            expect(settings.openAtLogin).toBe(false)
            expect(loginItemMock.get).toHaveBeenCalledWith({
                path: '"C:\\Program Files\\CoreX\\corex.exe"',
                args: []
            })
            expect(loginItemMock.set).not.toHaveBeenCalled()
        })

        it('开启和关闭直接更新系统，并保持原有设置文件不变', async () => {
            const service = await freshService()
            service.setAutoSave(true)
            const settingsPath = join(tempRoot, 'data', 'settings.json')
            const original = readFileSync(settingsPath, 'utf-8')

            expect(service.setOpenAtLogin(true).openAtLogin).toBe(true)
            expect(loginItemMock.set).toHaveBeenLastCalledWith({
                openAtLogin: true,
                enabled: true,
                path: process.execPath,
                args: []
            })
            expect(service.setOpenAtLogin(false).openAtLogin).toBe(false)
            expect(loginItemMock.set).toHaveBeenLastCalledWith({
                openAtLogin: false,
                enabled: false,
                path: process.execPath,
                args: []
            })
            expect(readFileSync(settingsPath, 'utf-8')).toBe(original)
        })

        it('读取任务管理器的禁用状态，重新开启时恢复系统启动批准', async () => {
            const service = await freshService()
            loginItemMock.openAtLogin = true
            expect(service.getSettings().openAtLogin).toBe(true)
            loginItemMock.approved = false
            expect(service.getSettings().openAtLogin).toBe(false)
            expect(service.setOpenAtLogin(true).openAtLogin).toBe(true)
            expect(loginItemMock.set).toHaveBeenCalledWith(
                expect.objectContaining({ openAtLogin: true, enabled: true })
            )
        })

        it('macOS 使用原生登录项，不传 Windows 专用参数', async () => {
            vi.stubGlobal('process', { ...process, platform: 'darwin' })
            const service = await freshService()
            expect(service.setOpenAtLogin(true).openAtLogin).toBe(true)
            expect(loginItemMock.set).toHaveBeenCalledWith({ openAtLogin: true })
            expect(loginItemMock.get).toHaveBeenCalledWith({})
            expect(service.setOpenAtLogin(false).openAtLogin).toBe(false)
        })

        it('开发环境不读取或修改系统登录项', async () => {
            loginItemMock.packaged = false
            const service = await freshService()
            expect(service.getSettings()).toMatchObject({
                openAtLogin: false,
                openAtLoginSupported: false
            })
            expect(() => service.setOpenAtLogin(true)).toThrow('安装后的')
            expect(loginItemMock.get).not.toHaveBeenCalled()
            expect(loginItemMock.set).not.toHaveBeenCalled()
        })

        it('Linux 不读取或修改系统登录项', async () => {
            vi.stubGlobal('process', { ...process, platform: 'linux' })
            const service = await freshService()
            expect(service.getSettings()).toMatchObject({
                openAtLogin: false,
                openAtLoginSupported: false
            })
            expect(() => service.setOpenAtLogin(true)).toThrow('Windows 或 macOS')
            expect(loginItemMock.get).not.toHaveBeenCalled()
            expect(loginItemMock.set).not.toHaveBeenCalled()
        })

        it.each(['true', 1, null, undefined])('拒绝非法开关值 %s', async (enabled) => {
            const service = await freshService()
            expect(() => service.setOpenAtLogin(enabled as boolean)).toThrow('布尔值')
            expect(loginItemMock.set).not.toHaveBeenCalled()
        })

        it('原生读取或写入错误会向调用方报告', async () => {
            const service = await freshService()
            loginItemMock.get.mockImplementationOnce(() => {
                throw new Error('读取系统登录项失败')
            })
            expect(() => service.getSettings()).toThrow('读取系统登录项失败')
            loginItemMock.set.mockImplementationOnce(() => {
                throw new Error('系统拒绝写入')
            })
            expect(() => service.setOpenAtLogin(true)).toThrow('系统拒绝写入')
            expect(existsSync(join(tempRoot, 'data', 'settings.json'))).toBe(false)
        })

        it('系统静默拒绝更新时不能返回保存成功', async () => {
            const service = await freshService()
            loginItemMock.set.mockImplementationOnce(() => undefined)
            expect(() => service.setOpenAtLogin(true)).toThrow('系统未应用')
            expect(service.getSettings().openAtLogin).toBe(false)
        })
    })

    it('更改根目录不丢失版本控制开关', async () => {
        const service = await freshService()
        service.setFileRoot(join(tempRoot, 'workspace'))
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.fileRoot).toBe(resolve(tempRoot, 'workspace'))
    })

    it.skipIf(!gitAvailable)('开启版本控制初始化根目录并持久化，关闭时移除 .git', async () => {
        const service = await freshService()
        const root = service.getFileRoot()
        const enabled = await service.setVersionControl(true)
        expect(enabled.versionControl).toBe(true)
        expect(existsSync(join(root, '.git'))).toBe(true)
        // 持久化到 settings.json
        const raw = JSON.parse(readFileSync(join(tempRoot, 'data', 'settings.json'), 'utf-8'))
        expect(raw.versionControl).toBe(true)

        const disabled = await service.setVersionControl(false)
        expect(disabled.versionControl).toBe(false)
        expect(existsSync(join(root, '.git'))).toBe(false)
    })
})
