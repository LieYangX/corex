<template>
    <Modal :title="handoff ? '任务交接' : '复制任务上下文'" wide @close="emit('close')">
        <div class="brief-form">
            <p class="brief-note">
                {{
                    handoff
                        ? '交接以 Markdown 保存，不覆盖已有记录。'
                        : '只复制下方预览，不读取文件正文，也不会自动发送给 AI。'
                }}
            </p>
            <fieldset class="brief-fields" :disabled="working || !!reportPath">
                <label>
                    已有结论
                    <textarea v-model="conclusion" class="field" rows="2" maxlength="3900" />
                </label>
                <label>
                    {{ handoff ? '待跟进事项' : '下一步' }}
                    <textarea v-model="nextStep" class="field" rows="2" maxlength="3900" />
                </label>
                <div v-if="directory" class="brief-picker">
                    <div class="brief-picker-header">
                        <strong
                            >{{ handoff ? '产出文件' : '文件引用' }}（已选
                            {{ selected.length }}）</strong
                        >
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
            <div v-if="handoff" class="brief-options">
                <label class="brief-check">
                    <input v-model="indexReport" type="checkbox" :disabled="working || indexed" />
                    将交接记录加入知识库
                </label>
                <label class="brief-check">
                    <input
                        v-model="saveMemory"
                        type="checkbox"
                        :disabled="working || remembered || !conclusion.trim()"
                    />
                    将结论存为任务记忆（关联交接原文）
                </label>
            </div>
            <label class="brief-preview">
                {{ handoff ? '交接预览' : '复制预览' }}
                <textarea class="field" :value="brief" rows="5" readonly />
            </label>
            <p v-if="reportPath" class="brief-note" role="status">
                已保存 {{ baseName(reportPath) }}{{ indexed ? ' · 已加入知识库' : ''
                }}{{ remembered ? ' · 已存为记忆' : '' }}
            </p>
        </div>
        <template #footer>
            <button class="btn ghost" @click="emit('close')">关闭</button>
            <button
                v-if="reportPath || previousReport"
                class="btn ghost"
                :disabled="working"
                @click="openReport(reportPath || previousReport)"
            >
                {{ reportPath ? '打开交接记录' : '打开上次交接' }}
            </button>
            <button
                v-if="handoff"
                class="btn primary"
                data-modal-keep-open
                :disabled="working || !canSave"
                @click="saveHandoff"
            >
                {{ working ? '处理中…' : reportPath ? '保存所选归档' : '保存交接' }}
            </button>
            <button
                v-else
                class="btn primary"
                data-modal-keep-open
                :disabled="working"
                @click="copyBrief"
            >
                复制给 AI
            </button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FileEntry, TaskDetail } from '@shared/types'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { baseName, parentDir } from '../utils/file-util'
import { formatTaskBrief, latestTaskRemark } from '../utils/task-brief'
import {
    enterTaskWorkspace,
    isWithinDirectory,
    taskWorkspaceDirectory
} from '../utils/task-workspace'
import Modal from './Modal.vue'
import { IconFolderOpen } from './icons'
import { showToast } from './toast'

const props = defineProps<{ detail: TaskDetail; handoff: boolean; initialNext: string }>()
const emit = defineEmits<{ close: [] }>()
const router = useRouter()
const conclusion = ref(latestTaskRemark(props.detail))
const nextStep = ref(props.initialNext)
const selected = ref<string[]>([])
const root = ref('')
const directory = computed(() => taskWorkspaceDirectory(props.detail.task, root.value) ?? '')
const reportDirectory = computed(() => (props.detail.task.workdir ? directory.value : root.value))
const folder = ref('')
const entries = ref<FileEntry[]>([])
const loading = ref(false)
const listFailed = ref(false)
const working = ref(false)
const indexReport = ref(false)
const saveMemory = ref(false)
const indexed = ref(false)
const remembered = ref(false)
const reportPath = ref('')
const previousReport = ref('')
const reportPrefix = `任务交接-${props.detail.task.id}-`
const brief = computed(() =>
    formatTaskBrief(
        {
            detail: props.detail,
            conclusion: conclusion.value,
            nextStep: nextStep.value,
            files: selected.value
        },
        props.handoff
    )
)
const canSave = computed(() =>
    reportPath.value
        ? (indexReport.value && !indexed.value) || (saveMemory.value && !remembered.value)
        : Boolean(
              reportDirectory.value &&
              (conclusion.value.trim() || nextStep.value.trim() || selected.value.length)
          )
)

/** 浏览任务目录，不读取正文；只允许选择当前任务目录内的条目。 */
async function loadFiles(target: string): Promise<void> {
    if (!root.value || !target || loading.value) return
    const base = directory.value || root.value
    if (!isWithinDirectory(target, base, true)) return
    folder.value = target
    loading.value = true
    const list = await callApi(() => desktopApi.file.list(target), '读取任务文件失败')
    listFailed.value = !list
    entries.value = (list ?? []).filter((entry) => isWithinDirectory(entry.path, base))
    if (props.handoff && target === base) {
        previousReport.value =
            entries.value
                .filter(
                    (entry) =>
                        !entry.is_dir &&
                        entry.name.startsWith(reportPrefix) &&
                        entry.name.endsWith('.md')
                )
                .sort((left, right) => right.name.localeCompare(left.name))[0]?.path ?? ''
    }
    loading.value = false
}

onMounted(async () => {
    root.value = (await callApi(() => desktopApi.file.dataDir(), '获取任务文件根目录失败')) ?? ''
    if (directory.value || props.handoff) await loadFiles(reportDirectory.value)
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

/** 先保存原文，再执行显式选择的归档；失败的归档可以重试，无需重建文件。 */
async function saveHandoff(): Promise<void> {
    if (working.value || !canSave.value) return
    working.value = true
    try {
        if (!reportPath.value) {
            const liveRoot = await callApi(
                () => desktopApi.file.dataDir(),
                '获取任务文件根目录失败'
            )
            if (!liveRoot || liveRoot !== root.value) {
                showToast('文件根目录已变更，请重新打开任务交接', 'info')
                return
            }
            const stamp = new Date().toISOString().replace(/[:.]/g, '-')
            const report = await callApi(
                () =>
                    desktopApi.file.create(
                        reportDirectory.value,
                        `${reportPrefix}${stamp}.md`,
                        false,
                        brief.value
                    ),
                '保存交接记录失败'
            )
            if (!report) return
            reportPath.value = report.path
            showToast('交接记录已保存', 'success')
        }
        const path = reportPath.value
        if (indexReport.value && !indexed.value) {
            const result = await callApi(() => desktopApi.kb.vectorize([path]), '加入知识库失败')
            indexed.value = Boolean(result?.items.some((item) => item.path === path && item.ok))
            if (result && !indexed.value) showToast('交接已保存，但未能加入知识库', 'error')
        }
        if (saveMemory.value && !remembered.value && conclusion.value.trim()) {
            const memory = await callApi(
                () =>
                    desktopApi.mem.add({
                        type: 'knowledge',
                        content: conclusion.value.trim(),
                        source: 'task',
                        sourceId: String(props.detail.task.id),
                        linkPath: path
                    }),
                '保存任务记忆失败'
            )
            remembered.value = Boolean(memory)
        }
    } finally {
        working.value = false
    }
}

/** 回到工作区打开交接原文。 */
function openReport(path: string): void {
    if (directory.value) enterTaskWorkspace(props.detail.task, root.value, false)
    emit('close')
    void router.push({ path: '/files', query: { file: path } })
}
</script>

<style scoped>
.brief-form,
.brief-fields,
.brief-options {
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
