export type DirectoryView = 'human' | 'ai'

/** 判断目录条目是否属于当前视图。 @author xiangwei */
export function isVisibleInDirectoryView(
    path: string,
    isDirectory: boolean,
    view: DirectoryView,
    convertedPaths: ReadonlySet<string>
): boolean {
    if (isDirectory) return true
    if (view === 'human') return !convertedPaths.has(path)
    return !/\.(?:docx?|xlsx?)$/i.test(path)
}
