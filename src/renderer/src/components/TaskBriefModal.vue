<template>
    <Modal title="复制任务上下文" wide @close="emit('close')">
        <div class="brief-form">
            <p class="brief-note">只复制下方预览，不读取文件正文，也不会自动发送给 AI。</p>
            <fieldset class="brief-fields" :disabled="working">
                <label>
                    已有结论
                    <textarea v-model="conclusion" class="field" rows="2" maxlength="3900" />
                </label>
                <label>
                    下一步
                    <textarea v-model="nextStep" class="field" rows="2" maxlength="3900" />
                </label>
                <div v-if="directory" class="brief-picker">
                    <div class="brief-picker-header">
                        <strong>文件引用（已选 {{ selected.length }}）</strong>
                        <button
                            v-if="folder !== directory"
                            class="btn tiny ghost"
                            @click="loadFiles(parentDir(folder))"
                        >
                            上一级
                        </button>
                    </div>
                    <div class="brief-path" :title="folder">{{ folder }}</div>
                    <div v-if="loading" class="brief-note" role="status">正在读取任务文件…</div>
                    <button
                        v-else-if="listFailed"
                        class="btn ghost tiny"
                        @click="loadFiles(folder)"
                    >
                        重新读取目录
                    </button>
                    <p v-else-if="!entries.length" class="brief-note">该目录没有文件。</p>
                    <div v-else class="brief-file-list">
                        <template v-for="entry in entries" :key="entry.path">
                            <button
                                v-if="entry.is_dir"
                                class="btn ghost tiny"
                                @click="loadFiles(entry.path)"
                            >
                                <IconFolderOpen /> {{ entry.name }}
                            </button>
                            <label v-else class="brief-check">
                                <input v-model="selected" type="checkbox" :value="entry.path" />
                                <span :title="entry.path">{{ entry.name }}</span>
                            </label>
                        </template>
                    </div>
                    <button v-if="selected.length" class="btn tiny ghost" @click="selected = []">
                        清空已选
                    </button>
                </div>
            </fieldset>
            <label class="brief-preview">
                复制预览
                <textarea class="field" :value="brief" rows="5" readonly />
            </label>
        </div>
        <template #footer>
            <button class="btn ghost" @click="emit('close')">关闭</button>
            <button class="btn primary" data-modal-keep-open :disabled="working" @click="copyBrief">
                复制给 AI
            </button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { FileEntry, TaskDetail } from '@shared/types'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { parentDir } from '../utils/file-util'
import { formatTaskBrief, latestTaskRemark } from '../utils/task-brief'
import { isWithinDirectory, taskWorkspaceDirectory } from '../utils/task-workspace'
import Modal from './Modal.vue'
import { IconFolderOpen } from './icons'
import { showToast } from './toast'

const props = defineProps<{ detail: TaskDetail; initialNext: string }>()
const emit = defineEmits<{ close: [] }>()
const conclusion = ref(latestTaskRemark(props.detail))
const nextStep = ref(props.initialNext)
const selected = ref<string[]>([])
const root = ref('')
const directory = computed(() => taskWorkspaceDirectory(props.detail.task, root.value) ?? '')
const folder = ref('')
const entries = ref<FileEntry[]>([])
const loading = ref(false)
const listFailed = ref(false)
const working = ref(false)
const brief = computed(() =>
    formatTaskBrief({
        detail: props.detail,
        conclusion: conclusion.value,
        nextStep: nextStep.value,
        files: selected.value
    })
)

/** 浏览任务目录，不读取正文；只允许选择当前任务目录内的条目。 */
async function loadFiles(target: string): Promise<void> {
    if (!root.value || !target || loading.value) return
    const base = directory.value
    if (!isWithinDirectory(target, base, true)) return
    folder.value = target
    loading.value = true
    const list = await callApi(() => desktopApi.file.list(target), '读取任务文件失败')
    listFailed.value = !list
    entries.value = (list ?? []).filter((entry) => isWithinDirectory(entry.path, base))
    loading.value = false
}

onMounted(async () => {
    root.value = (await callApi(() => desktopApi.file.dataDir(), '获取任务文件根目录失败')) ?? ''
    if (directory.value) await loadFiles(directory.value)
})

/** 复制预览中的本地文本，不调用任何模型。 */
async function copyBrief(): Promise<void> {
    working.value = true
    try {
        await navigator.clipboard.writeText(brief.value)
        showToast('任务上下文已复制', 'success')
    } catch {
        showToast('复制失败，可手动复制预览内容', 'error')
    } finally {
        working.value = false
    }
}
</script>

<style scoped>
.brief-form,
.brief-fields {
    display: grid;
    gap: 10px;
    min-width: 0;
}

.brief-fields {
    border: 0;
    padding: 0;
    margin: 0;
}

.brief-fields > label,
.brief-preview {
    display: grid;
    gap: 5px;
    font-size: 13px;
}

.brief-form textarea {
    width: 100%;
    resize: vertical;
}

.brief-note,
.brief-path {
    margin: 0;
    color: var(--ink-soft);
    font-size: 12px;
    overflow-wrap: anywhere;
}

.brief-picker {
    display: grid;
    gap: 6px;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    font-size: 13px;
}

.brief-picker-header,
.brief-check {
    display: flex;
    align-items: center;
    gap: 8px;
}

.brief-picker .btn {
    justify-self: start;
}

.brief-file-list {
    display: grid;
    align-content: start;
    gap: 4px;
    max-height: 130px;
    overflow: auto;
}

.brief-check span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
</style>
