<template>
    <div class="retrieval-settings">
        <p class="advanced-intro">
            默认参数适合日常使用。修改后点击「保存更改」；文档分块参数需要重新向量化后生效。
        </p>
        <fieldset
            v-for="group in retrievalGroups"
            :key="group.name"
            :disabled="disabled"
            class="parameter-group"
        >
            <legend>{{ group.name }}</legend>
            <div class="parameter-grid">
                <label v-for="field in group.items" :key="field.path" class="parameter-field">
                    <span class="parameter-label">{{ field.label }}</span>
                    <input
                        :value="readValue(field.path)"
                        class="field"
                        type="number"
                        :min="field.min"
                        :max="field.max"
                        :step="field.step"
                        required
                        @input="updateValue(field.path, ($event.target as HTMLInputElement).value)"
                    />
                    <span class="parameter-help">{{ field.desc }}</span>
                    <span
                        v-if="fieldError(field.path, field.min, field.max)"
                        class="parameter-error"
                    >
                        请输入 {{ field.min }}～{{ field.max }} 之间的数字
                    </span>
                </label>
            </div>
        </fieldset>
        <p class="weight-hint" :class="{ 'is-error': !weightsValid }" role="status">
            排序权重合计：{{ weightTotal }}（相关度 + 时间 + 点击必须等于 1，点击权重不超过 0.15）
        </p>
        <button class="btn ghost" :disabled="disabled" @click="$emit('reset')">恢复推荐参数</button>
        <span class="reset-hint">恢复后仍需保存，不会更改智能检索开关。</span>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { KbRetrievalConfig } from '@shared/types'
import { retrievalGroups } from './retrieval-fields'
import { cloneRetrieval } from './retrieval-draft'

const props = defineProps<{ modelValue: KbRetrievalConfig; disabled: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [config: KbRetrievalConfig]; reset: [] }>()

/** 读取一层或两层参数值。 */
function readValue(path: string): number {
    const [key, child] = path.split('.')
    const value = props.modelValue[key as keyof KbRetrievalConfig]
    return child ? (value as unknown as Record<string, number>)[child] : Number(value)
}

/** 写入独立草稿；空值保留为 NaN，阻止误保存成零。 */
function updateValue(path: string, raw: string): void {
    const next = cloneRetrieval(props.modelValue)
    const [key, child] = path.split('.')
    const value = raw.trim() === '' ? NaN : Number(raw)
    const record = next as unknown as Record<string, number | Record<string, number>>
    if (child) (record[key] as Record<string, number>)[child] = value
    else record[key] = value
    emit('update:modelValue', next)
}

/** 字段级范围检查用于就地提示，服务端仍执行完整校验。 */
function fieldError(path: string, min: number, max: number): boolean {
    const value = readValue(path)
    return !Number.isFinite(value) || value < min || value > max
}

const weightTotal = computed(() => {
    const { model, time, click } = props.modelValue.weights
    return (model + time + click).toFixed(2)
})
const weightsValid = computed(() => Math.abs(Number(weightTotal.value) - 1) < 0.001)
</script>

<style scoped>
.advanced-intro,
.reset-hint,
.weight-hint {
    color: var(--ink-soft);
    font-size: 12px;
    line-height: 1.7;
}
.advanced-intro {
    margin: 0 0 22px;
}
.parameter-group {
    padding: 0;
    border: 0;
    margin: 0 0 26px;
    min-width: 0;
}
.parameter-group legend {
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 14px;
    color: var(--ink);
}
.parameter-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px 24px;
}
.parameter-field {
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-width: 0;
}
.parameter-label {
    font-size: 12px;
    color: var(--ink);
}
.parameter-field .field {
    width: 100%;
}
.parameter-help {
    font-size: 11px;
    color: var(--ink-soft);
    line-height: 1.6;
}
.parameter-error,
.weight-hint.is-error {
    font-size: 12px;
    color: var(--danger);
}
.reset-hint {
    margin-left: 10px;
}
@media (max-width: 720px) {
    .parameter-grid {
        grid-template-columns: 1fr;
    }
    .reset-hint {
        display: block;
        margin: 8px 0 0;
    }
}
</style>
