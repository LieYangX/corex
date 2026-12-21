<!--
    插件参数动态表单（兼容薄封装）
    转译为统一动态表单（UnifiedSchemaForm）渲染，保持原 props 与
    validate() / getValues() 对外调用面不变，供 EventBlock 绑定弹窗复用。
-->
<template>
    <UnifiedSchemaForm
        ref="inner"
        :schema="schema"
        :id-prefix="idPrefix"
        mode="params"
        :initial-values="initialValues"
    />
</template>

<script setup lang="ts">
/**
 * 插件参数动态表单（兼容薄封装 → UnifiedSchemaForm）
 */

import { ref } from 'vue'
import type { PluginParamDef } from '@shared/types'
import UnifiedSchemaForm from './UnifiedSchemaForm.vue'

/** 组件属性 */
defineProps<{
    /** 插件参数定义列表 */
    schema: PluginParamDef[]
    /** 字段 ID 前缀（同一页面多处表单时避免重复） */
    idPrefix: string
    /** 初始值（挂载时一次性初始化，缺省按参数默认值） */
    initialValues?: Record<string, unknown>
}>()

/** 内部统一表单引用 */
const inner = ref<InstanceType<typeof UnifiedSchemaForm> | null>(null)

/**
 * 按插件参数定义校验当前值
 *
 * @returns 是否全部通过
 */
function validate(): boolean {
    return inner.value?.validate() ?? true
}

/**
 * 取当前表单值（浅拷贝，避免外部意外修改）
 *
 * @returns 表单值
 */
function getValues(): Record<string, unknown> {
    return inner.value?.getValues() ?? {}
}

defineExpose({ validate, getValues })
</script>
