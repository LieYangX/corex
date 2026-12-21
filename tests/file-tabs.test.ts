/**
 * 文件标签保存与页面恢复回归：受控异步请求模拟慢磁盘，不读写用户文件。
 * @author xiangwei
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, watch, type EffectScope } from 'vue'
import { MAX_EDITABLE_FILE_SIZE } from '../src/shared/constants'
import { useFileGit } from '../src/renderer/src/views/file-view/useFileGit'
import { useFileTabs, type FileTabsApi } from '../src/renderer/src/views/file-view/useFileTabs'
import type { FileBrowserApi } from '../src/renderer/src/views/file-view/useFileBrowser'
import {
    useEditorPanes,
    type EditorPanesApi
} from '../src/renderer/src/views/file-view/useEditorPanes'
import type { MarkdownPreviewApi } from '../src/renderer/src/views/file-view/useMarkdownPreview'
import type { FileEntry, FileTextContent } from '../src/shared/types'
import type { OpenFile } from '../src/renderer/src/views/file-view/types'

const api = vi.hoisted(() => ({
    read: vi.fn(),
    createTemp: vi.fn(),
    probe: vi.fn(),
    write: vi.fn(),
    saveAs: vi.fn(),
    delete: vi.fn(),
    open: vi.fn(),
    onChange: vi.fn(),
    toast: vi.fn(),
    settings: vi.fn()
}))
vi.mock('../src/renderer/src/api', () => ({
    desktopApi: { file: api, settings: { get: api.settings } }
}))
vi.mock('../src/renderer/src/utils/api-call', () => ({
    callApi: async (action: () => Promise<unknown>, errorTitle = '操作失败') => {
        try {
            return await action()
        } catch {
            api.toast(errorTitle, 'error')
            return undefined
        }
    }
}))
vi.mock('../src/renderer/src/components/toast', () => ({ showToast: api.toast }))

/** 构造可控制完成时机的请求。 */
function deferred<T>(): {
    promise: Promise<T>
    resolve: (value: T) => void
    reject: (reason: unknown) => void
} {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => {
        resolve = done
        reject = fail
    })
    return { promise, resolve, reject }
}

/** 模拟后端文本读取结构。 */
function diskText(text: string): FileTextContent {
    return { text, encoding: 'utf-8', bom: false }
}

/** 推进当前调用栈内的异步任务。 */
async function flush(): Promise<void> {
    for (let index = 0; index < 12; index++) await Promise.resolve()
    await nextTick()
}

describe('文件标签的数据保护', () => {
    let tabs: FileTabsApi
    let scope: EffectScope
    let disk: string
    let listener: ((paths: string[]) => void) | undefined
    let unsubscribe: ReturnType<typeof vi.fn>
    let panes: EditorPanesApi
    const path = 'C:/isolated-audit/note.md'

    beforeEach(() => {
        vi.useFakeTimers()
        vi.resetAllMocks()
        disk = 'original'
        listener = undefined
        unsubscribe = vi.fn()
        api.read.mockImplementation(async () => diskText(disk))
        api.probe.mockResolvedValue({ present: true, parentId: 'device:parent' })
        api.write.mockImplementation(async (_path, content, _encoding, _bom, expected) => {
            if (expected && expected.text !== disk) return false
            disk = content
            return true
        })
        api.onChange.mockImplementation((callback) => {
            listener = callback
            return unsubscribe
        })
        const browser = {
            refreshTree: vi.fn(async () => {}),
            browserCollapsed: ref(false),
            dataRoot: ref('C:/isolated-audit'),
            selectedDir: ref('')
        } as unknown as FileBrowserApi
        panes = useEditorPanes()
        panes.addPathToPane(path)
        const markdown = {
            clearMarkdownSearch: vi.fn(),
            scheduleMarkdownRender: vi.fn()
        } as unknown as MarkdownPreviewApi
        scope = effectScope()
        tabs = scope.run(() =>
            useFileTabs(
                browser,
                () => markdown,
                () => panes
            )
        )!
        tabs.openFiles.value.push({
            path,
            name: 'note.md',
            content: 'first edit',
            savedContent: disk,
            isMarkdown: true,
            isHtml: false,
            mode: 'edit',
            loading: false,
            renderedHtml: '',
            scrollTop: 0,
            encoding: 'utf-8',
            bom: false
        })
    })

    afterEach(() => {
        tabs.pauseFileActivity()
        scope.stop()
        vi.useRealTimers()
    })

    /** 当前响应式标签。 */
    function file(): OpenFile {
        return tabs.openFiles.value[0]
    }

    it('保存期间新增输入保持未保存，关闭时仍提示', async () => {
        const write = deferred<boolean>()
        api.write.mockReturnValueOnce(write.promise)
        const pending = tabs.saveActive()
        await flush()
        expect(api.write).toHaveBeenCalledWith(
            path,
            'first edit',
            'utf-8',
            false,
            diskText('original')
        )
        file().content = 'second edit'
        write.resolve(true)
        await pending
        expect(file().savedContent).toBe('first edit')
        expect(tabs.isDirty(file())).toBe(true)
        tabs.requestClose(file())
        expect(tabs.closeConfirm.value?.path).toBe(path)
        expect(tabs.openFiles.value).toHaveLength(1)
    })

    it('手动和自动保存按序执行，后一份内容不会被前一份覆盖', async () => {
        const first = deferred<boolean>()
        api.write.mockImplementationOnce(async (_path, content) => {
            await first.promise
            disk = content
            return true
        })
        const manual = tabs.saveActive()
        await flush()
        file().content = 'second edit'
        const automatic = tabs.autoSaveAll()
        await flush()
        expect(api.write).toHaveBeenCalledTimes(1)
        first.resolve(true)
        await Promise.all([manual, automatic])
        expect(api.write).toHaveBeenCalledTimes(2)
        expect(disk).toBe('second edit')
        expect(file().savedContent).toBe('second edit')
    })

    it('保存并关闭期间新增输入时保留标签', async () => {
        const write = deferred<boolean>()
        api.write.mockReturnValueOnce(write.promise)
        tabs.requestClose(file())
        const pending = tabs.confirmSaveAndClose()
        await flush()
        file().content = 'keep me'
        write.resolve(true)
        await pending
        expect(tabs.openFiles.value).toHaveLength(1)
        expect(tabs.isDirty(file())).toBe(true)
    })

    it('临时文件另存为期间继续输入仍保留未保存状态', async () => {
        const save = deferred<{ saved: boolean; path: string }>()
        file().temp = true
        file().content = '{"draft": true}'
        api.saveAs.mockReturnValueOnce(save.promise)
        const pending = tabs.saveActive()
        await flush()
        expect(api.saveAs).toHaveBeenCalledWith(
            path,
            '{"draft": true}',
            'C:/isolated-audit',
            'note.json'
        )
        expect(file().isMarkdown).toBe(false)
        file().content = 'edit during dialog'
        save.resolve({ saved: true, path: 'C:/isolated-audit/saved.md' })
        await pending
        expect(file().temp).toBe(false)
        expect(file().name).toBe('saved.md')
        expect(file().isMarkdown).toBe(true)
        expect(file().savedContent).toBe('{"draft": true}')
        expect(tabs.isDirty(file())).toBe(true)
    })

    it('切换草稿类型不改路径，手动选择覆盖识别结果，可恢复识别', () => {
        const draft = file()
        draft.content = '<html></html>'
        tabs.updateDraftFormat(draft)
        expect(draft.name).toBe('note.md')
        draft.temp = true
        draft.mode = 'preview'
        draft.renderedHtml = '旧预览'
        tabs.updateDraftFormat(draft)
        expect(draft).toMatchObject({
            path,
            name: 'note.html',
            isMarkdown: false,
            isHtml: true,
            mode: 'edit',
            renderedHtml: ''
        })

        tabs.updateDraftFormat(draft, 'html')
        draft.content = '[]'
        tabs.updateDraftFormat(draft)
        expect(draft.name).toBe('note.html')
        tabs.updateDraftFormat(draft, 'auto')
        expect(draft.name).toBe('note.json')
        expect(tabs.activePath.value).toBe(path)
        expect(tabs.findFile(path)).toBe(draft)
    })

    it('临时文件创建期间切换窗格，不抢焦点也不重复创建', async () => {
        const other = 'C:/isolated-audit/other.md'
        const origin = panes.activePaneId.value
        panes.addPathToPane(other)
        panes.moveTab(other, origin, origin, 'right')
        const target = panes.activePaneId.value
        const pending = deferred<FileEntry>()
        api.createTemp.mockReturnValueOnce(pending.promise)
        api.read.mockResolvedValueOnce(diskText(''))
        panes.activatePane(origin)
        const creating = tabs.createTempTab()
        await tabs.createTempTab()
        panes.activatePane(target)
        const draft = {
            path: 'C:/isolated-drafts/临时文件.md',
            name: '临时文件.md',
            is_dir: false,
            is_text: true,
            size: 0,
            mtime: ''
        }
        pending.resolve(draft)
        await creating
        expect(api.createTemp).toHaveBeenCalledTimes(1)
        expect(panes.findPaneByPath(draft.path)?.id).toBe(origin)
        expect(panes.activePaneId.value).toBe(target)
        expect(tabs.findFile(draft.path)?.temp).toBe(true)
    })

    it('保存失败不推进保存基线', async () => {
        api.write.mockRejectedValueOnce(new Error('disk unavailable'))
        await tabs.saveActive()
        expect(file().savedContent).toBe('original')
        expect(tabs.isDirty(file())).toBe(true)
    })

    it('二进制和超大文件作为独立标签，切换关闭时保留原文件', async () => {
        const entry: FileEntry = {
            name: 'archive.zip',
            path: 'C:/isolated-audit/archive.zip',
            is_dir: false,
            is_text: false,
            size: 256,
            mtime: ''
        }
        const large: FileEntry = {
            ...entry,
            name: 'large.md',
            path: 'C:/isolated-audit/large.md',
            is_text: true,
            size: MAX_EDITABLE_FILE_SIZE + 1
        }

        await tabs.openEntry(entry)
        await tabs.openEntry(large)
        expect(panes.activePane.value?.paths).toEqual([path, entry.path, large.path])
        expect(tabs.activeFile.value?.path).toBe(large.path)
        expect(tabs.activeFile.value?.external).toBe(true)
        expect(tabs.activeFile.value?.isMarkdown).toBe(false)
        expect(api.open).not.toHaveBeenCalled()
        expect(api.read).not.toHaveBeenCalled()

        panes.revealPath(path)
        expect(tabs.activeFile.value?.content).toBe('first edit')
        expect(tabs.isDirty(tabs.activeFile.value!)).toBe(true)
        await tabs.openEntry(entry)
        await tabs.openEntry(entry)
        expect(tabs.openFiles.value).toHaveLength(3)
        expect(tabs.activeFile.value?.path).toBe(entry.path)
        tabs.requestClose(tabs.activeFile.value!)
        expect(panes.activePane.value?.paths).toEqual([path, large.path])
        expect(tabs.findFile(path)?.content).toBe('first edit')
        expect(tabs.closeConfirm.value).toBeNull()
    })

    it('提示标签不会被保存、读取或外部变更同步', async () => {
        const entry: FileEntry = {
            name: 'archive.zip',
            path: 'C:/isolated-audit/archive.zip',
            is_dir: false,
            is_text: false,
            size: 256,
            mtime: ''
        }
        tabs.doClose(path)
        await tabs.openTab(entry)
        const external = tabs.activeFile.value!
        external.content = 'must not be written'
        expect(tabs.isDirty(external)).toBe(false)
        await tabs.saveActive()
        await tabs.autoSaveAll()
        await tabs.reloadTabContent(external)
        await tabs.reloadOpenTabs()
        await tabs.resumeFileActivity(async () => false)
        listener?.([entry.path])
        await flush()
        expect(api.write).not.toHaveBeenCalled()
        expect(api.read).not.toHaveBeenCalled()
        expect(api.open).not.toHaveBeenCalled()

        tabs.syncPathsAfterRename(entry.path, 'C:/isolated-audit/renamed.md')
        expect(tabs.activeFile.value?.name).toBe('renamed.md')
        expect(tabs.activeFile.value?.isMarkdown).toBe(false)
        expect(tabs.activeFile.value?.external).toBe(true)
        api.open.mockResolvedValueOnce(true)
        await expect(
            tabs.openWithSystem(tabs.activeFile.value!.path, tabs.activeFile.value!.name)
        ).resolves.toBe(true)
        expect(api.open).toHaveBeenCalledWith('C:/isolated-audit/renamed.md')
    })

    it('自动保存遇到外部修改不覆盖，手动确认后才覆盖', async () => {
        disk = 'external edit'
        await tabs.autoSaveAll()
        expect(disk).toBe('external edit')
        expect(tabs.diskConflict.value).toBeNull()
        await tabs.saveActive()
        expect(tabs.diskConflict.value?.file.path).toBe(path)
        await tabs.resolveDiskConflict(true)
        expect(disk).toBe('first edit')
        expect(tabs.diskConflict.value).toBeNull()
    })

    it('冲突选择重新读取后采用磁盘版本', async () => {
        disk = 'external edit'
        await tabs.saveActive()
        await tabs.resolveDiskConflict(false)
        expect(file().content).toBe('external edit')
        expect(tabs.isDirty(file())).toBe(false)
        expect(disk).toBe('external edit')
        expect(api.write).toHaveBeenCalledTimes(1)
    })

    it('离页期间的外部修改在回页补同步', async () => {
        file().content = disk
        await tabs.resumeFileActivity(async () => false)
        tabs.pauseFileActivity()
        disk = 'external edit while away'
        await tabs.resumeFileActivity(async () => false)
        expect(file().content).toBe(disk)
        expect(file().savedContent).toBe(disk)
        expect(unsubscribe).toHaveBeenCalled()
    })

    it('回页补同步不覆盖未保存编辑', async () => {
        disk = 'external edit'
        await tabs.resumeFileActivity(async () => false)
        expect(file().content).toBe('first edit')
        expect(file().savedContent).toBe('original')
        expect(api.toast).toHaveBeenCalledWith(expect.stringContaining('已在外部修改'), 'info')
    })

    it.each([
        "Error invoking remote method 'file:read': Error: ENOENT: no such file or directory",
        '{"error":"ENOENT: no such file or directory"}'
    ])('移动或删除后确认原目录稳定且文件持续不存在时静默关闭：%s', async (message) => {
        await tabs.resumeFileActivity(async () => false)
        api.probe.mockResolvedValue({ present: false, parentId: 'device:parent' })
        api.read.mockRejectedValueOnce(new Error(message))
        listener?.([path])
        await flush()
        await vi.advanceTimersByTimeAsync(500)
        await flush()
        expect(tabs.findFile(path)).toBeUndefined()
        expect(tabs.openFiles.value).toHaveLength(0)
        expect(api.toast).not.toHaveBeenCalledWith('读取文件失败', 'error')
    })

    it('文件短暂消失后重新出现时保留未保存编辑', async () => {
        await tabs.resumeFileActivity(async () => false)
        api.read.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'))
        api.probe
            .mockResolvedValueOnce({ present: false, parentId: 'device:parent' })
            .mockResolvedValueOnce({ present: true, parentId: 'device:parent' })
        listener?.([path])
        await flush()
        await vi.advanceTimersByTimeAsync(500)
        await flush()
        expect(file().content).toBe('first edit')
        expect(tabs.isDirty(file())).toBe(true)
        expect(api.toast).not.toHaveBeenCalledWith('读取文件失败', 'error')
        expect(api.toast).toHaveBeenCalledWith(expect.stringContaining('可复制到新文件'), 'info')
    })

    it.each([
        null,
        { present: false, parentId: 'different:mount' },
        { present: false, parentId: null }
    ])('无法确认原目录时保留未保存编辑且不提示不存在错误', async (probe) => {
        await tabs.resumeFileActivity(async () => false)
        api.read.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'))
        api.probe.mockResolvedValue(probe)
        listener?.([path])
        await flush()
        await vi.advanceTimersByTimeAsync(500)
        expect(file().content).toBe('first edit')
        expect(tabs.isDirty(file())).toBe(true)
        expect(api.toast).not.toHaveBeenCalledWith('读取文件失败', 'error')
    })

    it('读取请求返回前标签已重命名或关闭时不显示过期错误', async () => {
        await tabs.resumeFileActivity(async () => false)
        const read = deferred<FileTextContent>()
        api.read.mockReturnValueOnce(read.promise)
        listener?.([path])
        await flush()
        tabs.syncPathsAfterRename(path, 'C:/isolated-audit/renamed.md')
        read.reject(new Error('ENOENT: no such file or directory'))
        await flush()
        expect(tabs.findFile('C:/isolated-audit/renamed.md')?.content).toBe('first edit')
        expect(api.toast).not.toHaveBeenCalledWith('读取文件失败', 'error')
    })

    it('删除动作已关闭标签后，迟到的读取错误不会再弹出', async () => {
        await tabs.resumeFileActivity(async () => false)
        const read = deferred<FileTextContent>()
        api.read.mockReturnValueOnce(read.promise)
        listener?.([path])
        await flush()
        tabs.closeTabsUnder(path)
        read.reject(new Error('EACCES: permission denied'))
        await flush()
        expect(tabs.openFiles.value).toHaveLength(0)
        expect(api.toast).not.toHaveBeenCalledWith('读取文件失败', 'error')
    })

    it('保存时发现文件已删除，确认后关闭且不显示保存错误', async () => {
        await tabs.resumeFileActivity(async () => false)
        api.probe.mockResolvedValue({ present: false, parentId: 'device:parent' })
        api.write.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'))
        await tabs.saveActive()
        await vi.advanceTimersByTimeAsync(500)
        await flush()
        expect(tabs.findFile(path)).toBeUndefined()
        expect(api.toast).not.toHaveBeenCalledWith('保存文件失败', 'error')
    })

    it('缺失确认期间继续输入时保留新编辑', async () => {
        await tabs.resumeFileActivity(async () => false)
        api.read.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'))
        api.probe.mockResolvedValue({ present: false, parentId: 'device:parent' })
        listener?.([path])
        await flush()
        file().content = 'edit during confirmation'
        await vi.advanceTimersByTimeAsync(500)
        expect(file().content).toBe('edit during confirmation')
        expect(tabs.isDirty(file())).toBe(true)
    })

    it('二进制提示标签的文件被删除后也会关闭', async () => {
        const entry: FileEntry = {
            name: 'archive.zip',
            path: 'C:/isolated-audit/archive.zip',
            is_dir: false,
            is_text: false,
            size: 256,
            mtime: ''
        }
        await tabs.openEntry(entry)
        await tabs.resumeFileActivity(async () => false)
        api.probe.mockResolvedValue({ present: false, parentId: 'device:parent' })
        listener?.([entry.path])
        await flush()
        await vi.advanceTimersByTimeAsync(500)
        expect(tabs.findFile(entry.path)).toBeUndefined()
        expect(tabs.findFile(path)).toBeDefined()
        expect(api.open).not.toHaveBeenCalled()
    })

    it('版本回退重载遇到非缺失错误时保留标签', async () => {
        api.read.mockRejectedValueOnce(new Error('EACCES: permission denied'))
        await tabs.reloadOpenTabs()
        expect(tabs.findFile(path)?.content).toBe('first edit')
        expect(api.toast).toHaveBeenCalledWith('读取文件失败', 'error')
    })

    it('其他读取故障仍保留标签并提示错误', async () => {
        await tabs.resumeFileActivity(async () => false)
        api.read.mockRejectedValueOnce(new Error('EACCES: permission denied'))
        listener?.([path])
        await flush()
        expect(tabs.findFile(path)).toBeDefined()
        expect(api.toast).toHaveBeenCalledWith('读取文件失败', 'error')
    })

    it('读取磁盘期间开始输入时保留新增内容', async () => {
        file().content = disk
        const read = deferred<FileTextContent>()
        api.read.mockReturnValueOnce(read.promise)
        const pending = tabs.reloadTabContent(file())
        file().content = 'typed during read'
        read.resolve(diskText('external edit'))
        await pending
        expect(file().content).toBe('typed during read')
        expect(file().savedContent).toBe('original')
    })

    it('外部变更事件先核对内容，不把自己的保存误报为冲突', async () => {
        await tabs.resumeFileActivity(async () => false)
        await tabs.saveActive()
        listener?.([path])
        await flush()
        expect(api.toast.mock.calls.some(([text]) => String(text).includes('外部修改'))).toBe(false)
        expect(file().content).toBe('first edit')
    })

    it('切走后再回来，即使开关仍是true也恢复五分钟保存', async () => {
        await tabs.resumeFileActivity(async () => true)
        expect(vi.getTimerCount()).toBe(1)
        tabs.pauseFileActivity()
        expect(vi.getTimerCount()).toBe(0)
        await tabs.resumeFileActivity(async () => true)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
        expect(api.write).toHaveBeenCalledTimes(1)
    })

    it('旧设置请求在再次回页后返回，不覆盖新设置或触发watch重建计时器', async () => {
        const oldSettings = deferred<{ autoSave: boolean; versionControl: boolean }>()
        api.settings.mockReturnValueOnce(oldSettings.promise)
        api.settings.mockResolvedValueOnce({ autoSave: false, versionControl: false })
        const git = useFileGit({} as FileBrowserApi, tabs)
        const stop = watch(git.autoSaveEnabled, (enabled) => tabs.setAutoSaveTimer(enabled))
        let generation = 1
        const old = tabs.resumeFileActivity(async () => {
            await git.loadVcStatus(() => generation === 1)
            return git.autoSaveEnabled.value
        })
        tabs.pauseFileActivity()
        generation = 2
        await tabs.resumeFileActivity(async () => {
            await git.loadVcStatus(() => generation === 2)
            return git.autoSaveEnabled.value
        })
        oldSettings.resolve({ autoSave: true, versionControl: false })
        await old
        await nextTick()
        expect(git.autoSaveEnabled.value).toBe(false)
        expect(vi.getTimerCount()).toBe(0)
        stop()
    })

    it('离页后慢设置请求返回不会重启自动保存', async () => {
        const settings = deferred<boolean>()
        const pending = tabs.resumeFileActivity(() => settings.promise)
        tabs.pauseFileActivity()
        settings.resolve(true)
        await pending
        expect(vi.getTimerCount()).toBe(0)
    })
})
