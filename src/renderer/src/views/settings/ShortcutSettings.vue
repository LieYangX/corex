<script setup lang="ts">
import { computed, ref } from 'vue'
import {
    hasCustomShortcut,
    shortcutBindings,
    shortcutFromEvent,
    shortcutIds,
    shortcutKeys,
    shortcutLabel,
    shortcuts,
    updateShortcut,
    type ShortcutId
} from '../../utils/shortcuts'

const groups = [
    { id: 'app', label: '全局', detail: '在任意页面生效' },
    { id: 'workspace', label: '工作空间', detail: '管理文件和标签' },
    { id: 'editor', label: '文本编辑器', detail: '编辑器聚焦时生效' },
    { id: 'directory', label: '目录', detail: '编辑或输入文本时，保留原生按键' }
].map((group) => ({
    ...group,
    actions: shortcutIds.filter((id) => shortcuts[id].group === group.id)
}))

const activeGroup = ref(groups[0])
const recording = ref<ShortcutId | null>(null)
const feedback = ref<{ id?: ShortcutId; message: string; error?: boolean }>()
const hasChanges = computed(() => shortcutIds.some(hasCustomShortcut))
const gestures = computed(() => [
    { label: '关闭菜单、弹窗或查找栏', keys: 'Esc' },
    { label: '将选中文本带入查找', keys: `选中文字后按 ${shortcutLabel('find')}` },
    { label: '在浏览器打开链接', keys: `${shortcutKeys('Mod')[0]} + 点击链接` },
    { label: '将条目复制到目标目录', keys: `${shortcutKeys('Mod')[0]} + 拖拽` },
    { label: '拆分窗格', keys: '将标签拖到窗格边缘' }
])

function startRecording(id: ShortcutId): void {
    recording.value = id
    feedback.value = undefined
}

function recordShortcut(event: KeyboardEvent, id: ShortcutId): void {
    if (recording.value !== id) return
    const binding = shortcutFromEvent(event)
    if (binding === 'Tab' || binding === 'Shift+Tab') return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
        recording.value = null
        return
    }
    if (!binding || event.repeat) return
    const error = updateShortcut(id, binding)
    if (error) {
        feedback.value = { id, message: error, error: true }
    } else {
        recording.value = null
        feedback.value = { id, message: '已保存' }
    }
}

function restore(id?: ShortcutId): void {
    recording.value = null
    const error = updateShortcut(id)
    feedback.value = {
        id,
        message: error ?? (id ? '已恢复默认' : '已恢复全部默认快捷键'),
        error: Boolean(error)
    }
}

function otherBindings(id: ShortcutId): string {
    return shortcutBindings(id)
        .slice(1)
        .map((binding) => shortcutKeys(binding).join('+'))
        .join('、')
}
</script>

<template>
    <div class="shortcut-settings">
        <div class="shortcut-toolbar">
            <nav class="shortcut-groups" aria-label="快捷键分组">
                <button
                    v-for="group in groups"
                    :key="group.id"
                    type="button"
                    :aria-current="activeGroup.id === group.id ? 'true' : undefined"
                    @click="activeGroup = group"
                >
                    {{ group.label }}
                </button>
            </nav>
            <button class="btn ghost" type="button" :disabled="!hasChanges" @click="restore()">
                恢复全部默认
            </button>
        </div>

        <section class="shortcut-sheet" :aria-label="activeGroup.label">
            <header class="shortcut-columns">
                <span>操作</span>
                <span>按键绑定</span>
            </header>
            <div v-for="id in activeGroup.actions" :key="id" class="shortcut-row">
                <div class="shortcut-copy">
                    <strong>{{ shortcuts[id].label }}</strong>
                    <small v-if="shortcuts[id].hint">{{ shortcuts[id].hint }}</small>
                    <small
                        v-if="feedback?.id === id"
                        :class="{ 'shortcut-error': feedback.error }"
                        role="status"
                    >
                        {{ feedback.message }}
                    </small>
                </div>
                <div class="shortcut-controls">
                    <button
                        class="shortcut-binding"
                        type="button"
                        :data-shortcut-recording="recording === id ? '' : undefined"
                        :aria-label="`${shortcuts[id].label}：${recording === id ? '录入中，按 Esc 取消' : shortcutLabel(id)}`"
                        @click="startRecording(id)"
                        @keydown="recordShortcut($event, id)"
                        @blur="recording = null"
                    >
                        <span v-if="recording === id" class="shortcut-prompt">按下新组合键</span>
                        <template v-else>
                            <kbd v-for="key in shortcutKeys(shortcutBindings(id)[0])" :key="key">{{
                                key
                            }}</kbd>
                        </template>
                    </button>
                    <button
                        class="shortcut-reset"
                        type="button"
                        :aria-label="`恢复${shortcuts[id].label}的默认快捷键`"
                        :disabled="!hasCustomShortcut(id)"
                        @click="restore(id)"
                    >
                        恢复
                    </button>
                    <small v-if="otherBindings(id) && recording !== id" class="shortcut-aliases">
                        也可用 {{ otherBindings(id) }}
                    </small>
                </div>
            </div>
        </section>
        <div class="shortcut-footer">
            <span>{{ recording ? '按 Esc 取消录入' : activeGroup.detail }}</span>
            <span
                v-if="feedback && !feedback.id"
                :class="{ 'shortcut-error': feedback.error }"
                role="status"
            >
                {{ feedback.message }}
            </span>
        </div>

        <details class="shortcut-gestures">
            <summary>常用手势与通用操作</summary>
            <dl>
                <div v-for="gesture in gestures" :key="gesture.label">
                    <dt>{{ gesture.label }}</dt>
                    <dd>{{ gesture.keys }}</dd>
                </div>
            </dl>
        </details>
    </div>
</template>

<style scoped>
.shortcut-settings {
    --key-line: color-mix(in srgb, var(--ink) 17%, var(--line));
}
.shortcut-toolbar,
.shortcut-groups {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
.shortcut-toolbar {
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
}
.shortcut-groups button {
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    padding: 7px 11px;
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    cursor: pointer;
}
.shortcut-groups button:hover,
.shortcut-groups button[aria-current] {
    background: var(--accent-pale);
    color: var(--accent);
}
.shortcut-groups button[aria-current] {
    border-color: var(--line);
    font-weight: 600;
}
.shortcut-sheet {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    overflow: hidden;
}
.shortcut-columns,
.shortcut-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(150px, max-content);
    gap: 14px;
    align-items: center;
    padding: 11px 18px;
}
.shortcut-columns {
    background: var(--soft);
    color: var(--ink-soft);
    font-size: 11px;
    font-weight: 600;
}
.shortcut-columns span:last-child {
    text-align: right;
}
.shortcut-row {
    min-height: 54px;
    border-top: 1px solid var(--line);
}
.shortcut-copy strong,
.shortcut-copy small {
    display: block;
}
.shortcut-copy strong {
    color: var(--ink);
    font-size: 13px;
    font-weight: 600;
}
.shortcut-copy small {
    margin-top: 4px;
}
.shortcut-copy small,
.shortcut-aliases,
.shortcut-footer {
    color: var(--ink-soft);
    font-size: 11px;
}
.shortcut-controls {
    display: grid;
    grid-template-columns: 1fr auto;
    justify-items: end;
    align-items: center;
    gap: 4px 10px;
}
.shortcut-binding {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 30px;
    padding: 3px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink);
    cursor: pointer;
}
.shortcut-binding:hover,
.shortcut-binding[data-shortcut-recording] {
    border-color: var(--line);
    background: var(--accent-pale);
}
.shortcut-binding kbd {
    display: inline-grid;
    place-items: center;
    min-width: 22px;
    padding: 3px 5px 2px;
    border: 1px solid var(--key-line);
    border-bottom-width: 2px;
    border-radius: 5px;
    background: var(--card);
    font: 500 11px var(--font-mono);
    white-space: nowrap;
}
.shortcut-prompt,
.shortcut-reset {
    padding: 4px;
    color: var(--accent);
    font-size: 11px;
}
.shortcut-reset {
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    cursor: pointer;
}
.shortcut-reset:disabled {
    visibility: hidden;
}
.shortcut-aliases {
    grid-column: 1 / -1;
    text-align: right;
}
.shortcut-settings :is(button, summary):focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
}
.shortcut-footer {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    min-height: 16px;
    margin: 9px 0 15px;
}
.shortcut-settings .shortcut-error {
    color: var(--danger);
}
.shortcut-gestures {
    border-top: 1px solid var(--line);
    padding-top: 12px;
    color: var(--ink-soft);
    font-size: 12px;
}
.shortcut-gestures summary {
    width: fit-content;
    cursor: pointer;
}
.shortcut-gestures dl > div {
    display: flex;
    gap: 10px;
    justify-content: space-between;
    padding: 6px 0;
}
.shortcut-gestures dd {
    margin: 0;
    text-align: right;
}
@container (max-width: 430px) {
    .shortcut-columns,
    .shortcut-row {
        grid-template-columns: minmax(0, 1fr) minmax(0, auto);
        padding-inline: 10px;
    }
    .shortcut-aliases {
        max-width: 125px;
    }
}
</style>
