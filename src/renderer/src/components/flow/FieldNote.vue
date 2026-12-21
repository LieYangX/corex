<!--
    表单字段说明 / 错误提示
    错误优先展示，其次展示描述，均无则不渲染。
-->
<template>
    <p v-if="error" class="field-note-error">
        {{ error }}
    </p>
    <p v-else-if="description" class="field-note">
        {{ description }}
    </p>
</template>

<script setup lang="ts">
/**
 * 表单字段说明 / 错误提示
 */

/** 组件属性 */
defineProps<{
    /** 字段说明 */
    description?: string
    /** 校验错误 */
    error?: string
}>()
</script>

<style scoped>
.field-note,
.field-note-error {
    margin: 0;
    font-size: 11px;
}

.field-note {
    color: var(--ink-faint);
}

.field-note-error {
    color: var(--danger);
}
</style>
