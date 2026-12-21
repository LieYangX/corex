import { shallowRef } from 'vue'

type ShortcutGroup = 'app' | 'workspace' | 'directory' | 'editor'

interface ShortcutDefinition {
    group: ShortcutGroup
    label: string
    defaults: readonly string[]
    hint?: string
}

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)

const definitions = {
    searchAll: { group: 'app', label: '搜索全部', defaults: ['Mod+K'] },
    fullscreen: { group: 'app', label: '切换窗口全屏', defaults: ['F11'] },
    newTemp: { group: 'workspace', label: '新建临时文件', defaults: ['Mod+N'] },
    save: { group: 'workspace', label: '保存当前文件', defaults: ['Mod+S'] },
    close: { group: 'workspace', label: '关闭当前标签', defaults: ['Mod+W'] },
    nextTab: {
        group: 'workspace',
        label: '切换到下一个标签',
        defaults: ['Mod+Tab', 'Mod+PageDown']
    },
    previousTab: {
        group: 'workspace',
        label: '切换到上一个标签',
        defaults: ['Mod+Shift+Tab', 'Mod+PageUp', 'Mod+Shift+PageDown', 'Mod+Shift+PageUp']
    },
    find: { group: 'workspace', label: '打开或收起查找与替换', defaults: ['Mod+F'] },
    toggleDirectory: { group: 'workspace', label: '展开或收起目录', defaults: ['Mod+B'] },
    commit: {
        group: 'workspace',
        label: '提交版本快照',
        defaults: ['Mod+Shift+S'],
        hint: '需开启版本控制'
    },
    history: {
        group: 'workspace',
        label: '查看版本历史',
        defaults: ['Mod+H'],
        hint: '需开启版本控制'
    },
    reveal: { group: 'workspace', label: '在系统资源管理器中打开目录', defaults: ['Mod+Shift+E'] },
    findNext: { group: 'editor', label: '查找下一个匹配', defaults: ['Mod+G'] },
    findPrevious: { group: 'editor', label: '查找上一个匹配', defaults: ['Mod+Shift+G'] },
    fold: {
        group: 'editor',
        label: '折叠当前代码块',
        defaults: [isMac ? 'Cmd+Alt+[' : 'Ctrl+Shift+[']
    },
    unfold: {
        group: 'editor',
        label: '展开当前代码块',
        defaults: [isMac ? 'Cmd+Alt+]' : 'Ctrl+Shift+]']
    },
    foldAll: { group: 'editor', label: '折叠全部代码块', defaults: ['Ctrl+Alt+['] },
    unfoldAll: { group: 'editor', label: '展开全部代码块', defaults: ['Ctrl+Alt+]'] },
    selectAll: { group: 'directory', label: '全选当前目录条目', defaults: ['Mod+A'] },
    copy: { group: 'directory', label: '复制选中条目', defaults: ['Mod+C'] },
    cut: { group: 'directory', label: '剪切选中条目', defaults: ['Mod+X'] },
    paste: { group: 'directory', label: '粘贴到目标目录', defaults: ['Mod+V'] },
    undo: { group: 'directory', label: '撤销文件操作', defaults: ['Mod+Z'] },
    redo: { group: 'directory', label: '重做文件操作', defaults: ['Mod+Y', 'Mod+Shift+Z'] },
    delete: { group: 'directory', label: '删除选中条目', defaults: ['Delete'], hint: '支持多选' },
    rename: { group: 'directory', label: '重命名选中条目', defaults: ['F2'], hint: '支持多选' },
    open: { group: 'directory', label: '打开选中条目', defaults: ['Enter'] },
    up: { group: 'directory', label: '选中上一项', defaults: ['ArrowUp'] },
    down: { group: 'directory', label: '选中下一项', defaults: ['ArrowDown'] },
    first: { group: 'directory', label: '跳到列表首项', defaults: ['Home'] },
    last: { group: 'directory', label: '跳到列表末项', defaults: ['End'] },
    refresh: { group: 'directory', label: '刷新目录树', defaults: ['F5'] }
} satisfies Record<string, ShortcutDefinition>

export type ShortcutId = keyof typeof definitions
export const shortcuts: Readonly<Record<ShortcutId, ShortcutDefinition>> = definitions
export const shortcutIds = Object.keys(shortcuts) as ShortcutId[]

type Overrides = Partial<Record<ShortcutId, string>>

const storageKey = 'corex-shortcuts'
const supportedKey =
    /^(?:[A-Z0-9`~!@#$%^&*()_\-=[\]{}\\|;:'",.<>/?]|F(?:[1-9]|1\d|2[0-4])|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Delete|Backspace|Insert|Tab|Enter|Space)$/
const functionKey = /^F\d+$/
const directoryKeys = new Set(['Delete', 'Enter', 'ArrowUp', 'ArrowDown', 'Home', 'End'])
const reservedKeys = new Set(['F12', 'Mod+Shift+I', 'Mod+-', 'Mod+Shift+='])
const textCommands: Readonly<Partial<Record<string, ShortcutId>>> = {
    'Mod+A': 'selectAll',
    'Mod+C': 'copy',
    'Mod+X': 'cut',
    'Mod+V': 'paste',
    'Mod+Z': 'undo',
    'Mod+Y': 'redo',
    'Mod+Shift+Z': 'redo'
}
const repeatable = new Set<ShortcutId>([
    'up',
    'down',
    'first',
    'last',
    'nextTab',
    'previousTab',
    'findNext',
    'findPrevious'
])
const shiftedKeys: Readonly<Partial<Record<string, string>>> = {
    '{': '[',
    '}': ']',
    '+': '=',
    _: '-',
    ':': ';',
    '"': "'",
    '<': ',',
    '>': '.',
    '?': '/',
    '|': '\\',
    '~': '`',
    '!': '1',
    '@': '2',
    '#': '3',
    $: '4',
    '%': '5',
    '^': '6',
    '&': '7',
    '*': '8',
    '(': '9',
    ')': '0'
}
/** 把按键事件转成录入和匹配共用的组合。 */
export function shortcutFromEvent(event: KeyboardEvent): string | undefined {
    if (event.isComposing || event.getModifierState('AltGraph')) return
    const raw = event.key
    const key = raw === ' ' ? 'Space' : event.shiftKey && shiftedKeys[raw] ? shiftedKeys[raw] : raw
    let primary = key.length === 1 ? key.toUpperCase() : key
    if (event.altKey && !supportedKey.test(primary)) {
        if (event.code === 'BracketLeft') primary = '['
        if (event.code === 'BracketRight') primary = ']'
        if (/^(?:Key[A-Z]|Digit\d)$/.test(event.code)) primary = event.code.slice(-1)
    }
    if (!supportedKey.test(primary)) return
    return [
        event.ctrlKey ? 'Ctrl' : '',
        event.metaKey ? 'Cmd' : '',
        event.altKey ? 'Alt' : '',
        event.shiftKey ? 'Shift' : '',
        primary
    ]
        .filter(Boolean)
        .join('+')
}

function primaryModifier(binding: string): string {
    return binding.replace(/^(?:Ctrl|Cmd)\+/, 'Mod+')
}

function sameBinding(first: string, second: string): boolean {
    return (
        first === second || first === primaryModifier(second) || second === primaryModifier(first)
    )
}

function bindingError(id: ShortcutId, binding: string): string | undefined {
    const key = binding.split('+').at(-1) ?? ''
    const primary = primaryModifier(binding)
    if (reservedKeys.has(primary)) return '此快捷键已由应用保留，请换一个按键。'
    if (textCommands[primary] && textCommands[primary] !== id) {
        return '此快捷键用于原生文本编辑，请换一个按键。'
    }
    const allowedKey =
        primary.startsWith('Mod+') ||
        binding.startsWith('Alt+') ||
        functionKey.test(key) ||
        (binding === key && shortcuts[id].group === 'directory' && directoryKeys.has(key))
    if (
        !allowedKey ||
        !supportedKey.test(key) ||
        !/^(?:Mod\+|(?:Ctrl\+)?(?:Cmd\+)?)(?:Alt\+)?(?:Shift\+)?[^+]+$/.test(binding)
    ) {
        return '请使用 Ctrl、Cmd 或 Alt 加一个按键，或选用可用的功能键。'
    }
    return undefined
}

function bindingsOf(id: ShortcutId, overrides: Overrides): readonly string[] {
    const custom = overrides[id]
    if (custom) return [custom]
    const defaults = shortcuts[id].defaults
    // 旧版允许把 Ctrl+N 绑定给其他操作，升级时优先保留用户的整套快捷键。
    if (id === 'newTemp' && Object.values(overrides).some((key) => sameBinding(key, defaults[0]))) {
        return []
    }
    return defaults
}

function findConflict(
    id: ShortcutId,
    keys: readonly string[],
    overrides: Overrides
): ShortcutId | undefined {
    return shortcutIds.find(
        (other) =>
            other !== id &&
            bindingsOf(other, overrides).some((binding) =>
                keys.some((key) => sameBinding(key, binding))
            )
    )
}

function loadOverrides(): Overrides {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
        if (!saved || typeof saved !== 'object') return {}
        const overrides: Overrides = {}
        for (const id of shortcutIds) {
            const binding = (saved as Record<string, unknown>)[id]
            if (typeof binding === 'string' && !bindingError(id, binding)) overrides[id] = binding
        }
        return shortcutIds.some((id) => findConflict(id, bindingsOf(id, overrides), overrides))
            ? {}
            : overrides
    } catch {
        return {}
    }
}

const customBindings = shallowRef<Overrides>(loadOverrides())

export function shortcutBindings(id: ShortcutId): readonly string[] {
    return bindingsOf(id, customBindings.value)
}

export function hasCustomShortcut(id: ShortcutId): boolean {
    return customBindings.value[id] !== undefined
}

export function shortcutKeys(binding: string | undefined): string[] {
    if (!binding) return ['未绑定']
    return binding.split('+').map((key) => {
        if (key === 'Mod') return isMac ? 'Cmd' : 'Ctrl'
        if (key === 'ArrowUp') return '↑'
        if (key === 'ArrowDown') return '↓'
        if (key === 'ArrowLeft') return '←'
        if (key === 'ArrowRight') return '→'
        return key
    })
}

export function shortcutLabel(id: ShortcutId): string {
    return shortcutKeys(shortcutBindings(id)[0]).join('+')
}

function persistOverrides(overrides: Overrides): string | undefined {
    try {
        localStorage.setItem(storageKey, JSON.stringify(overrides))
        customBindings.value = overrides
    } catch {
        return '无法保存快捷键，请重试。'
    }
    return undefined
}

/** 保存单项绑定，省略按键时恢复该项，省略操作时恢复全部。 */
export function updateShortcut(id?: ShortcutId, binding?: string): string | undefined {
    if (!id) return persistOverrides({})
    const conflict = findConflict(
        id,
        binding ? [binding] : shortcuts[id].defaults,
        customBindings.value
    )
    if (conflict) return `此快捷键已用于「${shortcuts[conflict].label}」。`
    const error = binding && bindingError(id, binding)
    if (error) return error
    const overrides = { ...customBindings.value }
    if (
        !binding ||
        (shortcuts[id].defaults.length === 1 && shortcuts[id].defaults[0] === binding)
    ) {
        delete overrides[id]
    } else {
        overrides[id] = binding
    }
    return persistOverrides(overrides)
}

/** 根据当前按键和生效范围找出操作。录入期间暂停快捷键。 */
export function shortcutAction(
    event: KeyboardEvent,
    ...groups: ShortcutGroup[]
): ShortcutId | undefined {
    if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('[data-shortcut-recording]'))
    )
        return
    const binding = shortcutFromEvent(event)
    if (!binding) return
    return shortcutIds.find(
        (id) =>
            groups.includes(shortcuts[id].group) &&
            (!event.repeat || repeatable.has(id)) &&
            shortcutBindings(id).some((key) => sameBinding(binding, key))
    )
}
