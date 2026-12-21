/** Markdown 预览表格的单元格编辑交互，源文定位由纯函数负责。 */
import { locateMarkdownTableCell, replaceMarkdownTableCell } from './markdown-table-source'

/** 文件预览提供的表格编辑能力；未提供时表格保持只读。 */
export interface MarkdownTableEditor {
    getSource: () => string
    isCurrent?: () => boolean
    onChange: (source: string, next: string) => void
}

/** 单个预览容器的事件与活动编辑器。 */
interface EditingContext {
    editor: MarkdownTableEditor
    cancel: (() => void) | null
}

const contexts = new WeakMap<HTMLElement, EditingContext>()

/** 配置可编辑表格；重复调用只更新回调，不重复监听事件。 */
export function configureTableEditing(container: HTMLElement, editor?: MarkdownTableEditor): void {
    const existing = contexts.get(container)
    if (!editor) {
        existing?.cancel?.()
        return
    }
    if (existing) {
        existing.editor = editor
    } else {
        const context: EditingContext = { editor, cancel: null }
        contexts.set(container, context)
        container.addEventListener('dblclick', (event) => startCellEdit(container, context, event))
        container.addEventListener('keydown', (event) => {
            if (event.key !== 'F2' && event.key !== 'Enter') return
            if ((event.target as HTMLElement).matches('td[data-md-row], th[data-md-row]')) {
                startCellEdit(container, context, event)
            }
        })
    }
    for (const cell of container.querySelectorAll<HTMLElement>(
        '[data-md-table-line] td[data-md-row], [data-md-table-line] th[data-md-row]'
    )) {
        cell.tabIndex = 0
        cell.title = '双击或按 F2 编辑单元格'
        cell.classList.add('md-cell-editable')
    }
}

/** 移除预览容器时取消尚未确认的编辑。 */
export function disposeTableEditing(container: HTMLElement): void {
    contexts.get(container)?.cancel?.()
    contexts.delete(container)
}

/** 使用单元格携带的源行列定位，排序不会影响回写位置。 */
function startCellEdit(
    container: HTMLElement,
    context: EditingContext,
    event: MouseEvent | KeyboardEvent
): void {
    const target = event.target as HTMLElement | null
    if (target?.closest('.md-cell-editor, .md-th-resizer')) return
    const cell = target?.closest<HTMLTableCellElement>('td[data-md-row], th[data-md-row]')
    const table = cell?.closest<HTMLTableElement>('table[data-md-table-line]')
    if (!cell || !table || !container.contains(cell) || context.editor.isCurrent?.() === false)
        return
    const source = context.editor.getSource()
    const location = {
        tableLine: Number(table.dataset.mdTableLine),
        row: Number(cell.dataset.mdRow),
        col: Number(cell.dataset.mdCol)
    }
    const value = locateMarkdownTableCell(source, location)?.raw
    if (value === undefined) return
    event.preventDefault()
    event.stopPropagation()
    context.cancel?.()
    mountCellEditor(cell, context, source, location, value)
}

/** 用独立文本框编辑 Markdown，取消时恢复原 DOM，确认时交给宿主更新文件。 */
function mountCellEditor(
    cell: HTMLTableCellElement,
    context: EditingContext,
    source: string,
    location: { tableLine: number; row: number; col: number },
    value: string
): void {
    const original = Array.from(cell.childNodes)
    const panel = document.createElement('div')
    panel.className = 'md-cell-editor'
    const input = document.createElement('textarea')
    input.className = 'field md-cell-input'
    input.value = value
    input.rows = Math.min(6, Math.max(2, value.split('\n').length))
    input.setAttribute('aria-label', '编辑表格单元格')
    const actions = document.createElement('div')
    actions.className = 'md-cell-actions'
    const hint = document.createElement('span')
    hint.className = 'md-cell-hint'
    hint.textContent = 'Enter 确认 · Shift+Enter 换行 · Esc 取消'
    const error = document.createElement('div')
    error.className = 'md-cell-error'
    error.setAttribute('role', 'alert')
    const restore = (): void => {
        cell.replaceChildren(...original)
        cell.classList.remove('is-cell-editing')
        context.cancel = null
    }
    const commit = (): boolean => {
        if (context.editor.getSource() !== source) {
            error.textContent = '文档内容已变化，请取消后重新编辑此单元格。'
            return false
        }
        const next = replaceMarkdownTableCell(source, location, input.value)
        if (next === null) {
            error.textContent = '无法定位此单元格，请取消后重新打开预览。'
            return false
        }
        restore()
        if (next !== source) context.editor.onChange(source, next)
        else cell.focus()
        return true
    }
    for (const [label, action] of [
        ['取消', restore],
        ['确认', commit]
    ] as const) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = label === '确认' ? 'btn tiny primary' : 'btn tiny ghost'
        button.textContent = label
        button.addEventListener('click', (event) => {
            event.stopPropagation()
            action()
        })
        actions.appendChild(button)
    }
    panel.append(input, hint, error, actions)
    panel.addEventListener('click', (event) => event.stopPropagation())
    panel.addEventListener('dblclick', (event) => event.stopPropagation())
    panel.addEventListener('keydown', (event) => {
        if (event.isComposing) return
        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            restore()
            cell.focus()
        } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            commit()
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            event.stopPropagation()
            if (!commit()) return
            cell.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 's',
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    bubbles: true
                })
            )
        }
    })
    cell.replaceChildren(panel)
    cell.classList.add('is-cell-editing')
    context.cancel = restore
    input.focus()
    input.select()
}
