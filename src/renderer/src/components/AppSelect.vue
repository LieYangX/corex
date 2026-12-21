<script lang="ts">
/**
 * 自定义下拉选项类型
 * 每个选项包含显示标签、值与可选的禁用标记
 */
export interface AppSelectOption {
    label: string
    value: string | number
    disabled?: boolean
    /** 悬浮说明（选项 tooltip，如模式说明） */
    hint?: string
}
</script>

<script setup lang="ts">
/**
 * 玻璃拟态自定义下拉组件
 * 替代原生 <select>，自绘弹层（role=listbox）与全样式，
 * 与全局设计令牌（main.css）一致，兼容浅/深双主题。
 */

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { IconChevronDown } from './icons'

/** 组件属性 */
const props = withDefaults(
    defineProps<{
        /** 当前选中值（字符串或数字，可为空） */
        modelValue?: string | number | null
        /** 选项列表 */
        options?: AppSelectOption[]
        /** 无匹配时的占位文案 */
        placeholder?: string
        /** 是否禁用整个下拉 */
        disabled?: boolean
        /** 透传给触发器按钮的 ID（供 <label for> 关联） */
        id?: string
        /** 无障碍标签 */
        ariaLabel?: string
        /** 触发器按钮悬浮提示（当前选中项说明） */
        title?: string
        /** 菜单最小宽度（px，选项长名完整展示；缺省跟随触发按钮宽度） */
        menuMinWidth?: number
    }>(),
    {
        modelValue: null,
        options: () => [],
        placeholder: '请选择…',
        disabled: false,
        id: undefined,
        ariaLabel: undefined,
        title: undefined,
        menuMinWidth: 0
    }
)

/** 组件事件 */
const emit = defineEmits<{
    'update:modelValue': [value: string | number]
    change: [value: string | number]
}>()

/** 是否展开弹层 */
const open = ref(false)
let openVersion = 0
/** 键盘导航当前高亮项索引 */
const activeIndex = ref(-1)
/** 根节点引用（用于点击外部检测） */
const rootRef = ref<HTMLElement | null>(null)
/** 触发按钮引用（用于读取实时位置计算菜单坐标） */
const triggerRef = ref<HTMLButtonElement | null>(null)
/** 弹层引用（用于滚动定位） */
const menuRef = ref<HTMLElement | null>(null)

/**
 * 菜单定位状态（fixed 定位于视口坐标系）
 * 打开时先以 visibility: hidden 渲染测量，再置为 visible 避免闪烁
 */
interface MenuPosition {
    left: number
    top: number
    width: number
    maxHeight: number
    visibility: 'hidden' | 'visible'
}

/** 菜单当前定位状态 */
const menuStyle = ref<MenuPosition>({
    left: 0,
    top: 0,
    width: 0,
    maxHeight: 240,
    visibility: 'hidden'
})

/**
 * 归一化比较键：null/undefined 视为空串，其余转 String
 *
 * @param value 值
 * @returns 比较用字符串
 */
function toKey(value: string | number | null | undefined): string {
    return value === null || value === undefined ? '' : String(value)
}

/** 显示文本：命中选项取其标签，否则回退占位文案 */
const displayValue = computed(() => {
    const key = toKey(props.modelValue)
    const option = props.options.find((opt) => toKey(opt.value) === key)
    return option?.label ?? props.placeholder
})

/** 当前选中项在选项列表中的索引 */
function selectedIndex(): number {
    const key = toKey(props.modelValue)
    return props.options.findIndex((opt) => toKey(opt.value) === key)
}

/**
 * 展开 / 收起弹层
 */
function toggle(): void {
    if (props.disabled) return
    if (open.value) {
        close()
        return
    }
    void openMenu()
}

/**
 * 计算菜单宽度与水平位置（宽度贴近触发按钮，不窄于 menuMinWidth，限制在视口内）
 *
 * @param rect 触发按钮视口矩形
 * @returns 面板宽度与左边距
 */
function computeMenuBox(rect: DOMRect): { width: number; left: number } {
    const pad = 8
    const viewW = window.innerWidth
    const width = Math.min(Math.max(props.menuMinWidth, rect.width), viewW - pad * 2)
    const left = Math.min(Math.max(rect.left, pad), viewW - width - pad)
    return { width, left }
}

/**
 * 打开弹层：先铺开宽度再测量定位，最后显示（避免首次错位与闪现）
 *
 * 面板宽度决定文本换行、进而决定高度：若以初始宽度（0）渲染后测量高度，
 * 会把逐字换行后的超高值当作面板高度，翻转定位随之把面板推到离按钮很远的位置
 * （首次打开错位、二次打开正常的根因），因此先应用宽度再测高。
 */
async function openMenu(): Promise<void> {
    activeIndex.value = selectedIndex()
    const trigger = triggerRef.value
    if (trigger) {
        // 首帧即用最终宽度渲染（visibility: hidden，不可见），保证高度测量真实
        const rect = trigger.getBoundingClientRect()
        const { width, left } = computeMenuBox(rect)
        menuStyle.value = {
            left,
            top: rect.bottom + 6,
            width,
            maxHeight: menuStyle.value.maxHeight,
            visibility: 'hidden'
        }
    }
    const version = ++openVersion
    open.value = true
    addOpenListeners()
    await nextTick()
    if (version !== openVersion) return
    updatePosition()
    menuStyle.value.visibility = 'visible'
}

/**
 * 动态计算菜单位置：fixed 定位贴近触发按钮，视口空间不足时自动翻转/贴边
 */
function updatePosition(): void {
    const trigger = triggerRef.value
    const menu = menuRef.value
    if (!trigger || !menu) return
    const rect = trigger.getBoundingClientRect()
    const gap = 6
    const pad = 8
    const viewH = window.innerHeight
    const menuHeight = menu.offsetHeight
    const { width, left } = computeMenuBox(rect)
    // 垂直方向：下方可容纳则放下方；否则翻转到上方；空间都不足时取剩余较多一侧
    const spaceBelow = viewH - rect.bottom - gap - pad
    const spaceAbove = rect.top - gap - pad
    let top: number
    let maxHeight: number
    if (menuHeight <= spaceBelow || spaceBelow >= spaceAbove) {
        top = rect.bottom + gap
        maxHeight = Math.max(48, Math.min(240, spaceBelow))
    } else {
        // 上方翻转：菜单高度限制为可用空间，底部不越出按钮
        top = Math.max(pad, rect.top - gap - Math.min(menuHeight, Math.max(48, spaceAbove)))
        maxHeight = Math.max(48, Math.min(240, spaceAbove))
    }
    menuStyle.value = { left, top, width, maxHeight, visibility: menuStyle.value.visibility }
}

/**
 * 打开期间监听视口变化：滚动/缩放时菜单跟随触发按钮
 */
function addOpenListeners(): void {
    document.addEventListener('scroll', updatePosition, true)
    window.addEventListener('resize', updatePosition)
}

/**
 * 移除打开期间的监听
 */
function removeOpenListeners(): void {
    document.removeEventListener('scroll', updatePosition, true)
    window.removeEventListener('resize', updatePosition)
}

/** 关闭弹层并移除定位监听。 */
function close(): void {
    if (!open.value) return
    openVersion++
    open.value = false
    activeIndex.value = -1
    removeOpenListeners()
}

/**
 * 选择选项：关闭弹层，值变化时派发更新与变更事件
 *
 * @param opt 选项
 */
function selectOption(opt: AppSelectOption, event: Event): void {
    if (opt.disabled) return
    // 阻止默认行为：包裹 <label> 的默认动作会把对选项的点击转发给其关联的触发器按钮，
    // 合成第二次 click 导致菜单被重新打开；preventDefault 可阻止该转发
    event.preventDefault()
    event.stopPropagation()
    close()
    if (toKey(opt.value) === toKey(props.modelValue)) return
    emit('update:modelValue', opt.value)
    emit('change', opt.value)
}

/**
 * 计算下一个可聚焦（非禁用）选项索引
 *
 * @param dir 方向：1 向下，-1 向上
 * @returns 索引
 */
function moveActive(dir: 1 | -1): void {
    const enabled = props.options
        .map((opt, index) => (opt.disabled ? -1 : index))
        .filter((index) => index !== -1)
    if (!enabled.length) {
        activeIndex.value = -1
        return
    }
    let pos = enabled.indexOf(activeIndex.value)
    if (pos === -1) {
        // 未定位时回到首 / 尾
        pos = dir === 1 ? 0 : enabled.length - 1
    } else {
        pos += dir
        if (pos < 0) pos = enabled.length - 1
        if (pos >= enabled.length) pos = 0
    }
    activeIndex.value = enabled[pos]
    scrollActiveIntoView()
}

/**
 * 将高亮项滚动到菜单可视区域（手动设置 scrollTop，避免带动页面滚动）
 */
function scrollActiveIntoView(): void {
    const menu = menuRef.value
    if (!menu || activeIndex.value < 0) return
    const el = menu.querySelector(`[data-index="${activeIndex.value}"]`) as HTMLElement | null
    if (!el) return
    // 目标位置：选项居中于菜单可视区，再 clamp 到可滚动范围
    const target = el.offsetTop - menu.clientHeight / 2 + el.clientHeight / 2
    menu.scrollTop = Math.max(0, Math.min(target, menu.scrollHeight - menu.clientHeight))
}

/**
 * 触发器键盘交互：Esc / Enter / Space / 上下方向键
 *
 * @param event 键盘事件
 */
function onTriggerKeydown(event: KeyboardEvent): void {
    if (props.disabled) return
    if (event.key === 'Escape') {
        if (open.value) {
            event.preventDefault()
            close()
        }
        return
    }
    if (event.key === 'Enter') {
        event.preventDefault()
        if (open.value) {
            const opt = props.options[activeIndex.value]
            if (opt && !opt.disabled) {
                selectOption(opt, event)
            } else {
                close()
            }
        } else {
            toggle()
        }
        return
    }
    if (event.key === ' ') {
        event.preventDefault()
        toggle()
        return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (open.value) {
            moveActive(event.key === 'ArrowDown' ? 1 : -1)
        } else {
            const dir = event.key === 'ArrowDown' ? 1 : -1
            // 先打开完成定位，再执行方向移动
            void openMenu().then(() => moveActive(dir))
        }
    }
}

/**
 * 文档级点击监听：点击组件外部时关闭弹层（捕获阶段）
 * 菜单已 Teleport 到 body，不在 rootRef 子树内，需同时判断菜单自身
 *
 * @param event 鼠标事件
 */
function onDocumentClick(event: MouseEvent): void {
    if (!open.value) return
    const target = event.target as Node
    if (rootRef.value?.contains(target)) return
    if (menuRef.value?.contains(target)) return
    close()
}

/**
 * 文档级键盘监听：任意处按下 Esc 关闭弹层
 *
 * @param event 键盘事件
 */
function onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && open.value) {
        close()
    }
}

onMounted(() => {
    document.addEventListener('click', onDocumentClick, true)
    document.addEventListener('keydown', onDocumentKeydown)
})

onBeforeUnmount(() => {
    document.removeEventListener('click', onDocumentClick, true)
    document.removeEventListener('keydown', onDocumentKeydown)
    openVersion++
    removeOpenListeners()
})
</script>

<template>
    <div ref="rootRef" class="app-select" :class="{ 'is-disabled': disabled }">
        <button
            :id="id"
            ref="triggerRef"
            type="button"
            class="app-select-trigger"
            :class="{ 'is-open': open }"
            :disabled="disabled"
            :aria-label="ariaLabel"
            :title="title"
            role="combobox"
            aria-haspopup="listbox"
            :aria-expanded="open"
            @click="toggle"
            @keydown="onTriggerKeydown"
        >
            <span class="app-select-value">
                <!-- 触发区自定义渲染（缺省纯文本标签；模型选择用它展示厂商 tab） -->
                <slot name="value">{{ displayValue }}</slot>
            </span>
            <span class="app-select-chevron">
                <IconChevronDown class="app-select-chevron-icon" />
            </span>
        </button>

        <Teleport to="body">
            <Transition name="popup-fade">
                <div
                    v-if="open"
                    ref="menuRef"
                    class="app-select-menu popover-panel"
                    role="listbox"
                    :style="{
                        left: `${menuStyle.left}px`,
                        top: `${menuStyle.top}px`,
                        width: `${menuStyle.width}px`,
                        maxHeight: `${menuStyle.maxHeight}px`,
                        visibility: menuStyle.visibility
                    }"
                >
                    <div
                        v-for="(opt, index) in options"
                        :key="`${String(opt.value)}-${index}`"
                        class="app-select-option"
                        :class="{
                            'is-selected': toKey(opt.value) === toKey(modelValue),
                            'is-disabled': opt.disabled,
                            'is-active': activeIndex === index
                        }"
                        :data-index="index"
                        role="option"
                        :aria-selected="toKey(opt.value) === toKey(modelValue)"
                        :aria-disabled="opt.disabled || undefined"
                        :title="opt.hint"
                        @click="(e) => selectOption(opt, e)"
                    >
                        <!-- 选项自定义渲染（缺省纯文本标签；模型选择用它展示厂商 tab） -->
                        <slot name="option" :option="opt">{{ opt.label }}</slot>
                    </div>
                </div>
            </Transition>
        </Teleport>
    </div>
</template>

<style scoped>
.app-select {
    position: relative;
    display: inline-block;
    width: 100%;
}

.app-select-trigger {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
    height: 28px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--input-bg);
    font-family: var(--font-sans);
    font-size: 12px;
    line-height: normal;
    color: var(--ink);
    padding: 5px 28px 5px 10px;
    cursor: pointer;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition:
        border-color var(--dur-fast) var(--ease-motion),
        box-shadow var(--dur-fast) var(--ease-motion),
        background-color var(--dur-fast) var(--ease-motion);
}

.app-select-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
}

.app-select-chevron {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    color: var(--ink-soft);
    pointer-events: none;
    transition: transform var(--dur-base) var(--ease-motion);
}

.app-select-chevron-icon {
    width: 16px;
    height: 16px;
}

.app-select-trigger:focus-visible {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--focus-ring);
}

.app-select-trigger:not(:disabled):not(.is-open):hover {
    border-color: var(--line-strong);
}

.app-select-trigger.is-open {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--focus-ring);
}

.app-select-trigger.is-open .app-select-chevron {
    transform: translateY(-50%) rotate(180deg);
}

.app-select-trigger:disabled,
.app-select.is-disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

/* 复用浮层外壳，仅以透明度过渡显示和隐藏。 */
.app-select-menu {
    animation: none;
    overflow-y: auto;
}

.popup-fade-enter-active,
.popup-fade-leave-active {
    transition: opacity 150ms ease;
}

.popup-fade-enter-from,
.popup-fade-leave-to {
    opacity: 0;
}

.popup-fade-leave-active {
    pointer-events: none;
}

.app-select-menu::-webkit-scrollbar {
    width: 6px;
}

.app-select-menu::-webkit-scrollbar-track {
    background: transparent;
}

.app-select-menu::-webkit-scrollbar-thumb {
    background: var(--scroll-thumb);
    border-radius: 5px;
}

.app-select-menu::-webkit-scrollbar-thumb:hover {
    background: var(--line-strong);
}

.app-select-option {
    display: flex;
    align-items: center;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    font-size: 12px;
    color: var(--ink);
    cursor: pointer;
    gap: 8px;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.app-select-option:hover:not(.is-disabled) {
    background: var(--on-surface-hover);
}

.app-select-option.is-active {
    background: var(--on-surface-hover);
}

.app-select-option.is-selected {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
}

.app-select-option.is-disabled {
    color: var(--ink-faint);
    cursor: not-allowed;
    opacity: 0.6;
}
</style>
