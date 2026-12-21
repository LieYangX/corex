<!--
    插件导入确认弹窗
    展示 manifest 摘要与请求的权限清单，用户逐项勾选授权（默认全选，high risk 标红）。
    确认后按勾选的权限子集调用导入接口，未勾选的权限不授权。
-->
<template>
    <Modal :title="dialogTitle" @close="emit('cancel')">
        <div class="import-meta">
            <div class="import-meta-row">
                <span class="meta-key">{{ preview.key }}</span>
                <span class="badge published">v{{ preview.version }}</span>
                <span class="badge">{{ preview.type }}</span>
            </div>
            <p class="import-desc">{{ preview.description || '（暂无描述）' }}</p>
        </div>

        <template v-if="preview.permissions.length">
            <div class="perm-head">
                <span class="perm-title">权限确认</span>
                <button class="perm-toggle" @click="toggleAll">
                    {{ allSelected ? '取消全选' : '全选' }}
                </button>
            </div>
            <p class="perm-hint">
                勾选后插件才能使用对应能力；未勾选的权限不会授权，插件访问对应能力会报错。
            </p>
            <ul class="perm-list">
                <li
                    v-for="perm in preview.permissions"
                    :key="perm.id"
                    class="perm-row"
                    :class="{ high: perm.risk === 'high' }"
                >
                    <input
                        :id="`perm-${perm.id}`"
                        type="checkbox"
                        class="perm-check"
                        :checked="selected.has(perm.id)"
                        @change="toggle(perm.id)"
                    />
                    <label :for="`perm-${perm.id}`" class="perm-body">
                        <span class="perm-name">{{ perm.label }}</span>
                        <span class="perm-id">{{ perm.id }}</span>
                        <span class="badge" :class="riskClass(perm.risk)">
                            {{ riskLabel(perm.risk) }}
                        </span>
                        <span class="perm-desc">{{ perm.description }}</span>
                    </label>
                </li>
            </ul>
        </template>
        <p v-else class="perm-none">该插件不请求任何权限，可直接导入。</p>

        <template #footer>
            <button class="btn ghost" @click="emit('cancel')">取消</button>
            <button class="btn primary" @click="confirm">
                <IconShieldCheck />
                {{ confirmText }}
            </button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 插件导入确认弹窗
 * 接收导入预览，返回用户勾选的授权权限子集
 */

import { computed, ref } from 'vue'
import type { PermissionInfo, PluginImportPreview, PluginPermission } from '@shared/types'
import Modal from '../Modal.vue'
import { IconShieldCheck } from '../icons'

/** 弹窗属性：导入预览 + 模式（导入 / 重新授权） */
const props = defineProps<{
    preview: PluginImportPreview
    /** 用途：import 导入新插件 / grant 为已安装插件重新授权 */
    mode?: 'import' | 'grant'
    /** 初始勾选（grant 模式传当前已授权权限；缺省全选） */
    initialApproved?: PluginPermission[]
}>()

/** 确认 / 取消事件 */
const emit = defineEmits<{ confirm: [approved: PluginPermission[]]; cancel: [] }>()

/** 弹窗标题（导入 / 重新授权） */
const dialogTitle = computed(() =>
    props.mode === 'grant'
        ? `重新授权「${props.preview.name}」`
        : `导入插件「${props.preview.name}」`
)

/** 确认按钮文案 */
const confirmText = computed(() => (props.mode === 'grant' ? '保存授权' : '确认导入'))

/** 勾选状态：grant 模式按当前已授权，导入模式默认全选 */
const selected = ref<Set<PluginPermission>>(
    new Set(
        props.initialApproved && props.mode === 'grant'
            ? props.preview.permissions
                  .map((perm) => perm.id)
                  .filter((id) => props.initialApproved?.includes(id))
            : props.preview.permissions.map((perm) => perm.id)
    )
)

/** 是否全部勾选 */
const allSelected = computed(() => selected.value.size === props.preview.permissions.length)

/**
 * 切换单个权限勾选
 *
 * @param id 权限标识
 */
function toggle(id: PluginPermission): void {
    const next = new Set(selected.value)
    if (next.has(id)) {
        next.delete(id)
    } else {
        next.add(id)
    }
    selected.value = next
}

/**
 * 全选 / 取消全选
 */
function toggleAll(): void {
    selected.value = allSelected.value
        ? new Set()
        : new Set(props.preview.permissions.map((perm) => perm.id))
}

/**
 * 确认导入：按勾选子集返回
 */
function confirm(): void {
    emit('confirm', [...selected.value])
}

/**
 * 风险等级徽章样式类
 *
 * @param risk 风险等级
 * @returns 徽章样式类
 */
function riskClass(risk: PermissionInfo['risk']): string {
    return risk === 'high' ? 'failed' : risk === 'medium' ? 'running' : 'published'
}

/**
 * 风险等级中文标签
 *
 * @param risk 风险等级
 * @returns 中文标签
 */
function riskLabel(risk: PermissionInfo['risk']): string {
    return risk === 'high' ? '高风险' : risk === 'medium' ? '中风险' : '低风险'
}
</script>

<style scoped>
.import-meta {
    margin-bottom: 14px;
}

.import-meta-row {
    display: flex;
    align-items: center;
    gap: 8px;
}

.meta-key {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink);
}

.import-desc {
    margin: 6px 0 0;
    font-size: 12px;
    color: var(--ink-soft);
}

.perm-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
}

.perm-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.perm-toggle {
    border: none;
    background: none;
    padding: 0;
    font-size: 11px;
    color: var(--accent);
    cursor: pointer;
}

.perm-hint {
    margin: 0 0 10px;
    font-size: 11px;
    color: var(--ink-faint);
}

.perm-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 320px;
    overflow: auto;
}

.perm-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
    padding: 10px 12px;
}

.perm-row.high {
    border-color: var(--danger);
    background: color-mix(in srgb, var(--danger) 6%, var(--soft));
}

.perm-check {
    margin-top: 3px;
    accent-color: var(--accent);
    flex-shrink: 0;
}

.perm-body {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    cursor: pointer;
}

.perm-name {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.perm-id {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--ink-faint);
}

.perm-desc {
    width: 100%;
    margin: 2px 0 0;
    font-size: 11px;
    color: var(--ink-soft);
}

.perm-none {
    margin: 0;
    font-size: 12px;
    color: var(--ink-soft);
}
</style>
