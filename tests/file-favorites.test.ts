import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFileFavorites } from '../src/renderer/src/views/file-view/useFileFavorites'

describe('文件收藏', () => {
    const storage = new Map<string, string>()

    beforeEach(() => {
        storage.clear()
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value)
        })
    })

    afterEach(() => vi.unstubAllGlobals())

    it('持久保留不同目录的收藏并可取消', () => {
        const notes = 'C:\\work\\notes.md'
        const task = 'C:\\work\\tasks\\brief.md'
        const favorites = useFileFavorites()
        favorites.toggle(notes)
        favorites.toggle(task)

        const reopened = useFileFavorites()
        expect(reopened.paths.value).toEqual([notes, task])
        reopened.toggle(notes)
        expect(useFileFavorites().paths.value).toEqual([task])
    })

    it('同步改名或移动的路径，不误改同名前缀的其他目录', () => {
        const favorites = useFileFavorites()
        favorites.toggle('C:\\work\\task\\brief.md')
        favorites.toggle('C:\\work\\task-old\\brief.md')
        favorites.remap('C:\\work\\task', 'C:\\work\\archive')
        favorites.remap('C:\\work\\archive\\brief.md', 'C:\\work\\archive\\plan.md')

        expect(useFileFavorites().paths.value).toEqual([
            'C:\\work\\archive\\plan.md',
            'C:\\work\\task-old\\brief.md'
        ])
    })

    it('忽略损坏或非路径的存储数据', () => {
        storage.set('corex:file-favorites', '{broken')
        expect(useFileFavorites().paths.value).toEqual([])
        storage.set('corex:file-favorites', JSON.stringify([42, '', 'C:\\work\\notes.md']))
        expect(useFileFavorites().paths.value).toEqual(['C:\\work\\notes.md'])
    })
})
