<!--
    插件打开方式提示
    仅在用户主动选择「打开方式」时展示，可按插件记住选择。
-->
<template>
    <Modal v-if="request" title="打开方式" @close="answer('cancel')">
        <p class="mode-desc">选择「{{ request.pluginName }}」的打开方式</p>
        <p class="mode-hint">在工作区打开可切换多个插件；新窗口适合与主空间并排查看。</p>
        <p v-if="request.tabOpened" class="mode-hint">
            该插件已在工作区打开，选择页签将直接切到该页签。
        </p>
        <label class="mode-remember">
            <input v-model="remember" type="checkbox" />
            下次也用这个方式打开该插件
        </label>
        <p class="mode-hint">
            未勾选时仅本次生效，下次恢复默认页签；以后可从「更多」更改打开方式。
        </p>

        <template #footer>
            <button class="btn ghost" @click="answer('cancel')">取消</button>
            <button class="btn ghost" @click="answer('window')">
                <IconOpenInNew />
                新窗口打开
            </button>
            <button class="btn primary" @click="answer('tab')">在工作区打开</button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 插件打开方式提示（挂在应用外壳，全局唯一实例）
 *
 * 用户主动选择打开方式时展示，关闭弹窗 / Esc 视为取消，保留原偏好。
 * @author xiangwei
 */

import { computed, ref, watch } from 'vue'
import Modal from '../Modal.vue'
import { IconOpenInNew } from '../icons'
import {
    answerPluginOpenMode,
    getRememberedPluginOpenMode,
    pluginOpenModeRequest
} from './plugin-open-mode'

/** 当前待确认的打开请求（null 时不渲染弹窗） */
const request = computed(() => pluginOpenModeRequest.value)

/** 是否记住该插件的选择，每次请求重新回显 */
const remember = ref(false)
watch(
    request,
    (value) => {
        remember.value = value ? getRememberedPluginOpenMode(value.pluginKey) !== null : false
    },
    { immediate: true }
)

/**
 * 回传用户选择
 *
 * @param result 打开方式（页签 / 新窗口 / 取消）
 * @author xiangwei
 */
function answer(result: 'tab' | 'window' | 'cancel'): void {
    answerPluginOpenMode(result, remember.value)
}
</script>

<style scoped>
.mode-remember {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 16px 0 8px;
    font-size: 13px;
    color: var(--ink);
}

.mode-desc {
    margin: 0 0 8px;
    font-size: 13px;
    color: var(--ink);
}

.mode-hint {
    margin: 0 0 6px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
}
</style>
