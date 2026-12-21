<!--
    统一插件动态表单（入参规范化核心）
    按插件参数定义（PluginParamDef）动态渲染全部字段类型：
    string / number / boolean / select（含动态选项 optionsFrom）/ textarea / password /
    json / array / map / group（分组子字段按「组键.字段键」平铺），
    支持 visibleWhen 条件显隐；前端直调共享校验器 validatePluginParams。
    所有插件类型（operation / flow / schedule / …）的入参与配置共用本组件渲染。
-->
<template>
    <div v-if="schema.length" class="schema-form">
        <template v-for="field in visibleSchema" :key="field.key">
            <!-- 字符串 -->
            <div v-if="field.type === 'string'" class="form-field">
                <label class="form-label" :for="fieldId(field)">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <input
                    :id="fieldId(field)"
                    v-model="values[field.key]"
                    class="field"
                    type="text"
                    :placeholder="field.placeholder"
                    :maxlength="field.maxLength"
                />
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 数字 -->
            <div v-else-if="field.type === 'number'" class="form-field">
                <label class="form-label" :for="fieldId(field)">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <input
                    :id="fieldId(field)"
                    v-model.number="values[field.key]"
                    class="field"
                    type="number"
                    :placeholder="field.placeholder"
                    :min="field.min"
                    :max="field.max"
                />
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 布尔 -->
            <div v-else-if="field.type === 'boolean'" class="form-field">
                <label class="form-check" :for="fieldId(field)">
                    <input :id="fieldId(field)" v-model="values[field.key]" type="checkbox" />
                    <span>{{ field.label }}</span>
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 下拉（静态选项 / 动态选项 optionsFrom） -->
            <div v-else-if="field.type === 'select'" class="form-field">
                <label class="form-label" :for="fieldId(field)">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <AppSelect
                    :id="fieldId(field)"
                    :model-value="asModelValue(values[field.key])"
                    :options="selectOptions(field)"
                    :disabled="field.optionsFrom && loadingOptions.has(field.key)"
                    :placeholder="field.optionsFrom ? '加载中…' : '请选择…'"
                    @update:model-value="(v) => (values[field.key] = v)"
                />
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 多行文本 -->
            <div v-else-if="field.type === 'textarea'" class="form-field">
                <label class="form-label" :for="fieldId(field)">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <textarea
                    :id="fieldId(field)"
                    v-model="values[field.key]"
                    class="field form-textarea"
                    :rows="field.rows ?? 4"
                    :placeholder="field.placeholder"
                    :maxlength="field.maxLength"
                    spellcheck="false"
                ></textarea>
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 密码 -->
            <div v-else-if="field.type === 'password'" class="form-field">
                <label class="form-label" :for="fieldId(field)">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <input
                    :id="fieldId(field)"
                    v-model="values[field.key]"
                    class="field"
                    type="password"
                    :placeholder="field.placeholder"
                    :maxlength="field.maxLength"
                    autocomplete="off"
                />
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- JSON -->
            <div v-else-if="field.type === 'json'" class="form-field">
                <label class="form-label" :for="fieldId(field)">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </label>
                <textarea
                    :id="fieldId(field)"
                    v-model="values[field.key]"
                    class="field form-textarea form-json"
                    :rows="field.rows ?? 5"
                    :placeholder="field.placeholder ?? '{}'"
                    spellcheck="false"
                ></textarea>
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 字符串 / 数字数组 -->
            <div v-else-if="field.type === 'array'" class="form-field">
                <span class="form-label">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </span>
                <div v-for="(_, index) in arrayValues(field)" :key="index" class="array-row">
                    <input
                        v-model="arrayValues(field)[index]"
                        class="field"
                        :type="field.itemType === 'number' ? 'number' : 'text'"
                        :placeholder="field.itemPlaceholder"
                    />
                    <button
                        type="button"
                        class="btn tiny ghost array-remove"
                        title="移除"
                        @click="removeArrayItem(field, index)"
                    >
                        ×
                    </button>
                </div>
                <div class="array-actions">
                    <button
                        type="button"
                        class="btn tiny ghost"
                        :disabled="!canAddArrayItem(field)"
                        @click="addArrayItem(field)"
                    >
                        <IconPlus />
                        {{ field.itemLabel ?? '添加' }}
                    </button>
                </div>
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 键值映射（值可为简单类型或值对象字段组；表头 + 网格保证各列严格对齐） -->
            <div v-else-if="field.type === 'map'" class="form-field">
                <span class="form-label">
                    {{ field.label }}
                    <span v-if="field.required" class="form-required">*</span>
                </span>
                <div class="map-table" :style="mapGridStyle(field)">
                    <template v-if="(field.valueFields ?? []).length">
                        <span class="map-head">{{ field.keyLabel ?? '键' }}</span>
                        <span
                            v-for="vf in field.valueFields"
                            :key="`head-${vf.key}`"
                            class="map-head"
                        >
                            {{ vf.label }}
                            <span v-if="vf.required" class="form-required">*</span>
                        </span>
                        <span class="map-head" />
                    </template>
                    <template v-for="(row, index) in mapRows(field)" :key="`row-${index}`">
                        <input
                            v-model="row.key"
                            class="field map-key"
                            type="text"
                            :placeholder="field.keyLabel ?? '键'"
                        />
                        <template v-if="(field.valueFields ?? []).length">
                            <template v-for="vf in field.valueFields" :key="`${index}-${vf.key}`">
                                <input
                                    v-if="vf.type === 'string'"
                                    v-model="row.values[vf.key]"
                                    class="field"
                                    type="text"
                                    :placeholder="vf.placeholder"
                                />
                                <input
                                    v-else-if="vf.type === 'number'"
                                    v-model.number="row.values[vf.key]"
                                    class="field"
                                    type="number"
                                    :placeholder="vf.placeholder"
                                />
                                <input
                                    v-else-if="vf.type === 'boolean'"
                                    v-model="row.values[vf.key]"
                                    type="checkbox"
                                    class="map-check"
                                />
                                <AppSelect
                                    v-else-if="vf.type === 'select'"
                                    :model-value="asModelValue(row.values[vf.key])"
                                    :options="selectOptions(vf)"
                                    placeholder="请选择…"
                                    @update:model-value="(v) => (row.values[vf.key] = v)"
                                />
                                <input
                                    v-else
                                    v-model="row.values[vf.key]"
                                    class="field"
                                    type="text"
                                    :placeholder="vf.placeholder"
                                />
                            </template>
                        </template>
                        <input
                            v-else
                            v-model="row.values.value"
                            class="field"
                            :type="field.valueType === 'number' ? 'number' : 'text'"
                            :placeholder="field.placeholder"
                        />
                        <div class="map-actions">
                            <button
                                type="button"
                                class="btn tiny ghost array-remove"
                                title="复制条目（同名条目会自动合并为多条）"
                                @click="duplicateMapRow(field, index)"
                            >
                                <IconContentCopy />
                            </button>
                            <button
                                type="button"
                                class="btn tiny ghost array-remove"
                                title="移除"
                                @click="removeMapRow(field, index)"
                            >
                                ×
                            </button>
                        </div>
                    </template>
                </div>
                <div class="array-actions">
                    <button
                        type="button"
                        class="btn tiny ghost"
                        :disabled="!canAddMapRow(field)"
                        @click="addMapRow(field)"
                    >
                        <IconPlus />
                        添加条目
                    </button>
                </div>
                <FieldNote :description="field.description" :error="errors[field.key]" />
            </div>

            <!-- 分组（子字段按「组键.字段键」平铺在参数对象上） -->
            <div v-else-if="field.type === 'group'" class="form-group">
                <span class="form-group-title">{{ field.label }}</span>
                <div class="form-group-body">
                    <template v-for="sub in visibleChildren(field)" :key="sub.key">
                        <div v-if="sub.type === 'string'" class="form-field">
                            <label class="form-label" :for="childId(field, sub)">
                                {{ sub.label }}
                                <span v-if="sub.required" class="form-required">*</span>
                            </label>
                            <input
                                :id="childId(field, sub)"
                                v-model="values[`${field.key}.${sub.key}`]"
                                class="field"
                                type="text"
                                :placeholder="sub.placeholder"
                                :maxlength="sub.maxLength"
                            />
                            <FieldNote
                                :description="sub.description"
                                :error="errors[`${field.key}.${sub.key}`]"
                            />
                        </div>
                        <div v-else-if="sub.type === 'number'" class="form-field">
                            <label class="form-label" :for="childId(field, sub)">
                                {{ sub.label }}
                                <span v-if="sub.required" class="form-required">*</span>
                            </label>
                            <input
                                :id="childId(field, sub)"
                                v-model.number="values[`${field.key}.${sub.key}`]"
                                class="field"
                                type="number"
                                :placeholder="sub.placeholder"
                                :min="sub.min"
                                :max="sub.max"
                            />
                            <FieldNote
                                :description="sub.description"
                                :error="errors[`${field.key}.${sub.key}`]"
                            />
                        </div>
                        <div v-else-if="sub.type === 'boolean'" class="form-field">
                            <label class="form-check" :for="childId(field, sub)">
                                <input
                                    :id="childId(field, sub)"
                                    v-model="values[`${field.key}.${sub.key}`]"
                                    type="checkbox"
                                />
                                <span>{{ sub.label }}</span>
                                <span v-if="sub.required" class="form-required">*</span>
                            </label>
                            <FieldNote
                                :description="sub.description"
                                :error="errors[`${field.key}.${sub.key}`]"
                            />
                        </div>
                        <div v-else-if="sub.type === 'select'" class="form-field">
                            <label class="form-label" :for="childId(field, sub)">
                                {{ sub.label }}
                                <span v-if="sub.required" class="form-required">*</span>
                            </label>
                            <AppSelect
                                :id="childId(field, sub)"
                                :model-value="asModelValue(values[`${field.key}.${sub.key}`])"
                                :options="selectOptions(sub)"
                                placeholder="请选择…"
                                @update:model-value="(v) => (values[`${field.key}.${sub.key}`] = v)"
                            />
                            <FieldNote
                                :description="sub.description"
                                :error="errors[`${field.key}.${sub.key}`]"
                            />
                        </div>
                        <div v-else-if="sub.type === 'textarea'" class="form-field">
                            <label class="form-label" :for="childId(field, sub)">
                                {{ sub.label }}
                                <span v-if="sub.required" class="form-required">*</span>
                            </label>
                            <textarea
                                :id="childId(field, sub)"
                                v-model="values[`${field.key}.${sub.key}`]"
                                class="field form-textarea"
                                :rows="sub.rows ?? 4"
                                :placeholder="sub.placeholder"
                                :maxlength="sub.maxLength"
                                spellcheck="false"
                            ></textarea>
                            <FieldNote
                                :description="sub.description"
                                :error="errors[`${field.key}.${sub.key}`]"
                            />
                        </div>
                    </template>
                </div>
            </div>
        </template>
    </div>
    <p v-else class="schema-hint">该插件没有可配置参数</p>
</template>

<script setup lang="ts">
/**
 * 统一插件动态表单
 * 覆盖全部 PluginParamType 字段类型，前后端共用同一份 schema 与校验器
 */

import { computed, reactive, ref } from 'vue'
import type { PluginParamDef } from '@shared/types'
import { validatePluginParams } from '@shared/validate'
import AppSelect, { type AppSelectOption } from '../../components/AppSelect.vue'
import FieldNote from './FieldNote.vue'
import { desktopApi } from '../../api'
import { callApi } from '../../utils/api-call'
import { toPlainValue } from '../../utils/plain-value'
import { IconContentCopy, IconPlus } from '../icons'

/** 组件属性 */
const props = defineProps<{
    /** 插件参数定义列表 */
    schema: PluginParamDef[]
    /** 字段 ID 前缀（同一页面多处表单时避免重复） */
    idPrefix: string
    /** 表单模式（params 执行参数 / config 固定配置，目前仅影响无参数提示文案） */
    mode?: 'params' | 'config'
    /** 初始值（挂载时一次性初始化，缺省按参数默认值） */
    initialValues?: Record<string, unknown>
}>()

/** 表单值（组件内部管理，挂载时按初始值 + 参数默认值填充） */
// 表单值：Vue v-model 需可赋值给 input 的宽松类型（字符串 / 数字 / 布尔 / 数组 / 映射混合）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const values = reactive<Record<string, any>>(buildInitialValues())

/** 字段级校验错误（key → 中文信息） */
const errors = reactive<Record<string, string>>({})

/** 动态选项加载中集合（key → 加载中） */
const loadingOptions = ref(new Set<string>())

/** 动态选项缓存（key → 选项列表） */
const optionCache = new Map<string, AppSelectOption[]>()

/** 数组字段内部行（reactive 容器，模板增删即时响应） */
const arrayRows = reactive<Record<string, Array<string | number>>>({})

/** 映射字段行（值可为简单类型或值对象字段组） */
interface MapRow {
    key: string
    values: Record<string, unknown>
}

/** 映射字段内部行（reactive 容器，模板增删即时响应） */
const mapRowsStore = reactive<Record<string, MapRow[]>>({})

/**
 * 构建初始值：初始值优先，缺省回退参数默认值
 *
 * @returns 初始值对象
 */
function buildInitialValues(): Record<string, unknown> {
    const result: Record<string, unknown> = { ...(props.initialValues ?? {}) }
    for (const param of props.schema) {
        if (result[param.key] === undefined) {
            result[param.key] = param.default
        }
        // 分组子字段默认值按平铺键填充
        if (param.type === 'group') {
            for (const sub of param.fields ?? []) {
                const subKey = `${param.key}.${sub.key}`
                if (result[subKey] === undefined) {
                    result[subKey] = sub.default
                }
            }
        }
    }
    return result
}

/**
 * 按 visibleWhen 条件过滤后的字段列表
 */
const visibleSchema = computed(() => props.schema.filter((field) => isVisible(field)))

/**
 * 字段是否可见（visibleWhen 指定键等于指定值时显示）
 *
 * @param field 字段定义
 * @returns 是否可见
 */
function isVisible(field: PluginParamDef): boolean {
    const rule = field.visibleWhen
    if (!rule) {
        return true
    }
    return values[rule.key] === rule.value
}

/**
 * 分组内按 visibleWhen 过滤后的子字段
 *
 * @param group 分组字段
 * @returns 可见子字段
 */
function visibleChildren(group: PluginParamDef): PluginParamDef[] {
    return (group.fields ?? []).filter((sub) => isVisible(sub))
}

/**
 * 生成字段 DOM ID
 *
 * @param field 字段定义
 * @returns ID
 */
function fieldId(field: PluginParamDef): string {
    return `schema-${props.idPrefix}-${field.key}`
}

/**
 * 生成分组子字段 DOM ID
 *
 * @param group 分组字段
 * @param sub 子字段
 * @returns ID
 */
function childId(group: PluginParamDef, sub: PluginParamDef): string {
    return `schema-${props.idPrefix}-${group.key}-${sub.key}`
}

/**
 * 将任意表单值归一化为下拉组件接受的模型值类型
 *
 * @param value 表单值
 * @returns 归一化后的模型值
 */
function asModelValue(value: unknown): string | number | null | undefined {
    return value as string | number | null | undefined
}

/**
 * 取同一表单内另一个 map 字段当前的键集合（选项联动用，随输入实时变化）
 *
 * @param sourceKey 来源 map 字段的键
 * @returns 键列表（按输入顺序，已去空）
 */
function fieldValueKeys(sourceKey: string): string[] {
    const rows = mapRowsStore[sourceKey]
    if (rows) {
        return rows.map((row) => row.key.trim()).filter(Boolean)
    }
    const raw = values[sourceKey]
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        return Object.keys(raw as Record<string, unknown>)
    }
    return []
}

/**
 * 下拉选项：静态 options 直接返回；optionsFrom 异步从程序接口拉取（带缓存）
 *
 * @param field 字段定义
 * @returns 选项列表
 */
function selectOptions(field: PluginParamDef): AppSelectOption[] {
    const placeholder: AppSelectOption = { label: '请选择…', value: '', disabled: true }
    if (!field.optionsFrom && field.optionsFromField) {
        // 选项来自同一表单内另一个 map 字段的键（如「环境类型」的键 = 服务可选的环境）
        const keys = fieldValueKeys(field.optionsFromField)
        if (keys.length) {
            return [placeholder, ...keys.map((key) => ({ label: key, value: key }))]
        }
        // 来源字段还没渲染 / 键为空时退回静态 options 兜底（插件可自带一份快照）
    }
    if (!field.optionsFrom) {
        return [
            placeholder,
            ...(field.options ?? []).map((opt) => ({ label: opt.label, value: opt.value }))
        ]
    }
    const cached = optionCache.get(field.key)
    if (cached) {
        return cached
    }
    // 触发异步加载（并发去重由 loadingOptions 集合承载）
    if (!loadingOptions.value.has(field.key)) {
        loadingOptions.value = new Set([...loadingOptions.value, field.key])
        void loadDynamicOptions(field)
    }
    return [{ label: '加载中…', value: '', disabled: true }]
}

/**
 * 异步加载动态选项并缓存
 *
 * @param field 字段定义
 */
async function loadDynamicOptions(field: PluginParamDef): Promise<void> {
    const source = field.optionsFrom
    if (!source) {
        return
    }
    try {
        const options = await callApi(
            () =>
                desktopApi.plugin.resolveOptions({
                    channel: source.channel,
                    valueKey: source.valueKey,
                    labelKey: source.labelKey
                }),
            '加载选项失败'
        )
        if (options) {
            optionCache.set(field.key, [
                { label: '请选择…', value: '', disabled: true },
                ...options
            ])
        }
    } finally {
        loadingOptions.value = new Set([...loadingOptions.value].filter((key) => key !== field.key))
    }
}

/**
 * 数组字段行（与 values 同步的双向绑定视图）
 *
 * @param field 数组字段
 * @returns 行数组
 */
function arrayValues(field: PluginParamDef): Array<string | number> {
    let rows = arrayRows[field.key]
    if (!rows) {
        const initial = Array.isArray(values[field.key])
            ? [...(values[field.key] as unknown[])]
            : []
        rows = initial as Array<string | number>
        arrayRows[field.key] = rows
    }
    return rows
}

/**
 * 数组是否还能添加（达上限禁用）
 *
 * @param field 数组字段
 * @returns 是否可添加
 */
function canAddArrayItem(field: PluginParamDef): boolean {
    return field.maxItems === undefined || arrayValues(field).length < field.maxItems
}

/**
 * 添加数组条目
 *
 * @param field 数组字段
 */
function addArrayItem(field: PluginParamDef): void {
    if (!canAddArrayItem(field)) {
        return
    }
    arrayValues(field).push(field.itemType === 'number' ? 0 : '')
}

/**
 * 移除数组条目
 *
 * @param field 数组字段
 * @param index 下标
 */
function removeArrayItem(field: PluginParamDef, index: number): void {
    arrayValues(field).splice(index, 1)
}

/**
 * 映射表的网格列模板：键列 + 各值字段列 + 删除按钮列
 *
 * @param field 映射字段
 * @returns 内联样式（grid-template-columns）
 */
function mapGridStyle(field: PluginParamDef): Record<string, string> {
    const valueCount = Math.max((field.valueFields ?? []).length, 1)
    return {
        gridTemplateColumns: `minmax(120px, 1fr) repeat(${valueCount}, minmax(104px, 1fr)) 62px`
    }
}

/**
 * 映射字段行（键值对，与 values 同步的双向绑定视图）
 *
 * @param field 映射字段
 * @returns 行数组
 */
function mapRows(field: PluginParamDef): MapRow[] {
    let rows = mapRowsStore[field.key]
    if (!rows) {
        const raw = values[field.key]
        const hasValueFields = (field.valueFields ?? []).length > 0
        rows = []
        if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
            // 值为数组时表示同名条目的多条配置（复制条目后只改了选项），展开为多行
            for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
                for (const item of Array.isArray(value) ? value : [value]) {
                    rows.push({
                        key,
                        values: hasValueFields
                            ? { ...((item as Record<string, unknown>) ?? {}) }
                            : { value: item as string | number }
                    })
                }
            }
        }
        mapRowsStore[field.key] = rows
    }
    return rows
}

/**
 * 映射是否还能添加（达上限禁用）
 *
 * @param field 映射字段
 * @returns 是否可添加
 */
function canAddMapRow(field: PluginParamDef): boolean {
    return field.maxKeys === undefined || mapRows(field).length < field.maxKeys
}

/**
 * 添加映射条目
 *
 * @param field 映射字段
 */
function addMapRow(field: PluginParamDef): void {
    if (!canAddMapRow(field)) {
        return
    }
    const hasValueFields = (field.valueFields ?? []).length > 0
    const initialValues: Record<string, unknown> = {}
    if (hasValueFields) {
        for (const sub of field.valueFields ?? []) {
            initialValues[sub.key] = sub.default
        }
    } else {
        initialValues.value = field.valueType === 'number' ? 0 : ''
    }
    mapRows(field).push({ key: '', values: initialValues })
}

/**
 * 复制映射条目（插到原条目下方，键与值原样带过来——同名条目会合并为多条）
 *
 * @param field 映射字段
 * @param index 下标
 */
function duplicateMapRow(field: PluginParamDef, index: number): void {
    if (!canAddMapRow(field)) {
        return
    }
    const rows = mapRows(field)
    const source = rows[index]
    if (!source) {
        return
    }
    rows.splice(index + 1, 0, { key: source.key, values: { ...source.values } })
}

/**
 * 移除映射条目
 *
 * @param field 映射字段
 * @param index 下标
 */
function removeMapRow(field: PluginParamDef, index: number): void {
    mapRows(field).splice(index, 1)
}

/**
 * 按插件参数定义校验当前值，失败时回显字段级错误
 *
 * @returns 是否全部通过
 */
function validate(): boolean {
    for (const key of Object.keys(errors)) {
        delete errors[key]
    }
    // 提交前把数组 / 映射内部行同步回值对象
    syncRowsToValues()
    const paramErrors = validatePluginParams(values, props.schema)
    for (const error of paramErrors) {
        if (error.key) {
            errors[error.key] = error.message
        }
    }
    return paramErrors.length === 0
}

/**
 * 把数组 / 映射内部行同步回值对象（提交 / 取值前调用）
 */
function syncRowsToValues(): void {
    for (const [key, rows] of Object.entries(arrayRows)) {
        // 清洗：过滤空字符串条目
        values[key] = rows.filter((item) => item !== '')
    }
    for (const [key, rows] of Object.entries(mapRowsStore)) {
        // 简单值映射（无 valueFields）最终值为标量；值对象映射为对象
        const field = props.schema.find((item) => item.key === key)
        const hasValueFields = (field?.valueFields ?? []).length > 0
        // 同名条目（复制后只改选项）合并成数组，单个条目仍保持对象 / 标量
        const grouped = new Map<string, unknown[]>()
        for (const row of rows) {
            const rowKey = row.key.trim()
            if (!rowKey) {
                continue
            }
            const value = hasValueFields ? row.values : row.values.value
            const list = grouped.get(rowKey)
            if (list) {
                list.push(value)
            } else {
                grouped.set(rowKey, [value])
            }
        }
        const result: Record<string, unknown> = {}
        for (const [rowKey, list] of grouped) {
            result[rowKey] = list.length > 1 ? list : list[0]
        }
        values[key] = result
    }
}

/**
 * 取当前表单值（浅拷贝，避免外部意外修改）
 *
 * @returns 表单值
 */
function getValues(): Record<string, unknown> {
    syncRowsToValues()
    // 值对象为 reactive，嵌套数组 / 对象仍是响应式代理，需剥离后才能经 IPC 结构化克隆
    return toPlainValue({ ...values })
}

/**
 * 覆盖表单值（配置导入用；数组 / 映射重建内部行）
 *
 * @param next 新值
 */
function setValues(next: Record<string, unknown>): void {
    for (const key of Object.keys(values)) {
        delete values[key]
    }
    for (const [key, value] of Object.entries(next)) {
        values[key] = value
    }
    // 重建数组 / 映射内部行（reactive 容器逐键清空）
    for (const key of Object.keys(arrayRows)) {
        delete arrayRows[key]
    }
    for (const key of Object.keys(mapRowsStore)) {
        delete mapRowsStore[key]
    }
    // 补默认值（缺失字段）
    for (const param of props.schema) {
        if (values[param.key] === undefined) {
            values[param.key] = param.default
        }
    }
}

defineExpose({ validate, getValues, setValues })
</script>

<style scoped>
.schema-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.form-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.form-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
}

.form-required {
    color: var(--danger);
    margin-left: 2px;
}

.form-check {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--ink-soft);
    cursor: pointer;
}

.form-check input {
    accent-color: var(--accent);
}

.form-textarea {
    resize: vertical;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.6;
}

.form-json {
    min-height: 90px;
}

.form-note {
    margin: 0;
    font-size: 11px;
    color: var(--ink-faint);
}

.form-error {
    margin: 0;
    font-size: 11px;
    color: var(--danger);
}

.schema-hint {
    margin: 0;
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-sans);
}

/* 数组行 */
.array-row {
    display: flex;
    align-items: center;
    gap: 8px;
}

.array-row .field {
    flex: 1;
}

/* 映射表：表头 + 数据行共用同一套网格列，保证逐列对齐 */
.map-table {
    display: grid;
    gap: 8px;
    align-items: center;
}

.map-head {
    font-size: 11px;
    color: var(--ink-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.map-check {
    justify-self: start;
    margin: 0;
}

.map-table .array-remove {
    justify-self: start;
}

/* 映射行操作（复制 / 删除） */
.map-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    justify-self: start;
}

.map-actions .array-remove {
    justify-self: auto;
}

.array-remove {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    padding: 0;
    font-size: 14px;
    line-height: 1;
}

.array-actions {
    display: flex;
    justify-content: flex-end;
}

/* 分组 */
.form-group {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
    background: var(--soft);
}

.form-group-title {
    display: block;
    margin-bottom: 8px;
    font-size: 11px;
    font-weight: 600;
    color: var(--ink-faint);
}

.form-group-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
}
</style>
