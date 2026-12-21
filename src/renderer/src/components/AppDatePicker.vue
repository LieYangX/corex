<script setup lang="ts">
/**
 * 自定义日期选择器
 * 替代原生 <input type="date">：自绘日历弹层（周一为周起始），
 * 与全局设计令牌（main.css）一致，兼容浅/深双主题。
 * v-model 读写 'YYYY-MM-DD' 字符串，清除时派发 null。
 */

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { IconCalendar, IconChevronLeft, IconChevronRight } from './icons'

/** 组件属性 */
const props = withDefaults(
    defineProps<{
        /** 当前选中日期（YYYY-MM-DD，null 表示未选择） */
        modelValue?: string | null
        /** 未选择时的占位文案 */
        placeholder?: string
        /** 透传给触发器按钮的 ID（供 <label for> 关联） */
        id?: string
        /** 无障碍标签 */
        ariaLabel?: string
    }>(),
    {
        modelValue: null,
        placeholder: '选择日期',
        id: undefined,
        ariaLabel: undefined
    }
)

/** 组件事件 */
const emit = defineEmits<{
    'update:modelValue': [value: string | null]
    change: [value: string | null]
}>()

/** 星期表头（周一为周起始） */
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

/** 日历弹层固定宽度 */
const POPUP_WIDTH = 288

/** 是否展开弹层 */
const open = ref(false)
let openVersion = 0
/** 光标日期（驱动显示月份与键盘导航，仅弹层打开期间有意义） */
const cursor = ref(new Date())
/** 根节点引用（用于点击外部检测） */
const rootRef = ref<HTMLElement | null>(null)
/** 触发按钮引用（用于读取实时位置计算弹层坐标） */
const triggerRef = ref<HTMLButtonElement | null>(null)
/** 弹层引用（用于测量与滚动定位） */
const popupRef = ref<HTMLElement | null>(null)

/** 弹层定位状态（fixed 定位于视口坐标系） */
interface PopupPosition {
    left: number
    top: number
    visibility: 'hidden' | 'visible'
}

/** 弹层当前定位状态 */
const popupStyle = ref<PopupPosition>({ left: 0, top: 0, visibility: 'hidden' })

/** 光标所在年月（驱动日历网格与标题） */
const viewYear = computed(() => cursor.value.getFullYear())
const viewMonth = computed(() => cursor.value.getMonth())

/** 标题文本（如「2026年8月」） */
const monthLabel = computed(() => `${viewYear.value}年${viewMonth.value + 1}月`)

/** 光标日期字符串（YYYY-MM-DD，键盘导航高亮用） */
const cursorStr = computed(() => formatDate(cursor.value))

/** 选中日期字符串（空串表示未选择） */
const selectedStr = computed(() => props.modelValue ?? '')

/** 触发框显示文本：选中日期或占位文案 */
const displayValue = computed(() => props.modelValue || props.placeholder)

/** 日历格子（42 个 = 6 周 × 7 列，前后月日期补位） */
interface DayCell {
    /** 日期字符串 YYYY-MM-DD */
    date: string
    /** 是否属于当前显示月 */
    inMonth: boolean
    /** 是否今天 */
    isToday: boolean
    /** 是否选中 */
    isSelected: boolean
}

/** 日历格子列表 */
const cells = computed<DayCell[]>(() => {
    const list: DayCell[] = []
    const offset = weekdayOffset(viewYear.value, viewMonth.value)
    for (let i = 0; i < 42; i++) {
        const d = new Date(viewYear.value, viewMonth.value, 1 - offset + i)
        list.push({
            date: formatDate(d),
            inMonth: d.getMonth() === viewMonth.value,
            isToday: formatDate(d) === todayStr(),
            isSelected: formatDate(d) === selectedStr.value
        })
    }
    return list
})

/**
 * 格式化日期为 YYYY-MM-DD（本地时区）
 *
 * @param date 日期
 * @returns 格式化字符串
 */
function formatDate(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

/**
 * 本地今天日期字符串
 *
 * @returns YYYY-MM-DD
 */
function todayStr(): string {
    return formatDate(new Date())
}

/**
 * 计算某月 1 号距周一的天数偏移
 *
 * @param year 年份
 * @param month 月份（0-11）
 * @returns 偏移天数
 */
function weekdayOffset(year: number, month: number): number {
    return (new Date(year, month, 1).getDay() + 6) % 7
}

/**
 * 解析日期字符串为本地 Date
 *
 * @param value YYYY-MM-DD
 * @returns 日期
 */
function parseDate(value: string): Date {
    const [year, month, day] = value.split('-').map(Number)
    return new Date(year, month - 1, day)
}

/**
 * 展开 / 收起弹层
 */
function toggle(): void {
    if (open.value) {
        close()
        return
    }
    void openMenu()
}

/**
 * 打开弹层：光标定位到选中日期（或今天），渲染后测量定位
 */
async function openMenu(): Promise<void> {
    // 光标初始定位：优先选中日期，否则今天
    cursor.value = props.modelValue ? parseDate(props.modelValue) : new Date()
    const version = ++openVersion
    popupStyle.value.visibility = 'hidden'
    open.value = true
    addOpenListeners()
    await nextTick()
    if (version !== openVersion) return
    updatePosition()
    popupStyle.value.visibility = 'visible'
}

/**
 * 动态计算弹层位置：fixed 定位贴近触发按钮，视口空间不足时自动翻转
 */
function updatePosition(): void {
    const trigger = triggerRef.value
    const popup = popupRef.value
    if (!trigger || !popup) return
    const rect = trigger.getBoundingClientRect()
    const gap = 6
    const pad = 8
    const viewW = window.innerWidth
    const viewH = window.innerHeight
    const popupHeight = popup.offsetHeight
    // 水平对齐：与按钮左对齐，越界时 clamp 到视口内
    const left = Math.min(Math.max(rect.left, pad), viewW - POPUP_WIDTH - pad)
    // 垂直方向：下方可容纳则放下方；否则翻转到上方
    const spaceBelow = viewH - rect.bottom - gap - pad
    const spaceAbove = rect.top - gap - pad
    const top =
        popupHeight <= spaceBelow || spaceBelow >= spaceAbove
            ? rect.bottom + gap
            : Math.max(pad, rect.top - gap - popupHeight)
    popupStyle.value = { left, top, visibility: popupStyle.value.visibility }
}

/**
 * 打开期间监听视口变化：滚动/缩放时弹层跟随触发按钮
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

/**
 * 关闭弹层
 */
function close(): void {
    if (!open.value) return
    openVersion++
    open.value = false
    removeOpenListeners()
}

/**
 * 选择日期：派发更新与变更事件后关闭
 *
 * @param date 日期字符串
 */
function selectDate(date: string): void {
    if (date !== props.modelValue) {
        emit('update:modelValue', date)
        emit('change', date)
    }
    close()
}

/**
 * 点击日期格子（前后月补位日先切换到对应月份再选中）
 *
 * @param cell 日期格子
 */
function pickDate(cell: DayCell): void {
    if (!cell.inMonth) {
        // 补位日：切换到其所在月份，光标落位后选中
        cursor.value = parseDate(cell.date)
    }
    selectDate(cell.date)
}

/**
 * 切换显示月份（光标保持同日，目标月无该日时取月末）
 *
 * @param delta 月份偏移（±1）
 */
function shiftMonth(delta: number): void {
    const target = new Date(viewYear.value, viewMonth.value + delta, 1)
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
    cursor.value = new Date(
        target.getFullYear(),
        target.getMonth(),
        Math.min(cursor.value.getDate(), lastDay)
    )
}

/**
 * 键盘移动光标日期（自动跨月，视图跟随）
 *
 * @param delta 天数偏移
 */
function shiftDay(delta: number): void {
    cursor.value = new Date(
        cursor.value.getFullYear(),
        cursor.value.getMonth(),
        cursor.value.getDate() + delta
    )
}

/**
 * 跳转到今天并选中
 */
function goToday(): void {
    cursor.value = new Date()
    selectDate(todayStr())
}

/**
 * 清除选中日期
 */
function clearDate(): void {
    if (props.modelValue !== null) {
        emit('update:modelValue', null)
        emit('change', null)
    }
    close()
}

/**
 * 触发器键盘交互：Esc 关闭、Enter 选中光标日期、空格开合、方向键移动光标
 *
 * @param event 键盘事件
 */
function onTriggerKeydown(event: KeyboardEvent): void {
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
            selectDate(cursorStr.value)
        } else {
            void openMenu()
        }
        return
    }
    if (event.key === ' ') {
        event.preventDefault()
        toggle()
        return
    }
    if (open.value && event.key.startsWith('Arrow')) {
        event.preventDefault()
        const deltas: Record<string, number> = {
            ArrowLeft: -1,
            ArrowRight: 1,
            ArrowUp: -7,
            ArrowDown: 7
        }
        shiftDay(deltas[event.key])
    }
}

/**
 * 文档级点击监听：点击组件外部时关闭弹层（捕获阶段）
 * 弹层已 Teleport 到 body，不在 rootRef 子树内，需同时判断弹层自身
 *
 * @param event 鼠标事件
 */
function onDocumentClick(event: MouseEvent): void {
    if (!open.value) return
    const target = event.target as Node
    if (rootRef.value?.contains(target)) return
    if (popupRef.value?.contains(target)) return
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
    <div ref="rootRef" class="app-date-picker">
        <button
            :id="id"
            ref="triggerRef"
            type="button"
            class="app-date-trigger"
            :class="{ 'is-open': open, 'is-empty': !modelValue }"
            :aria-label="ariaLabel"
            :aria-expanded="open"
            @click="toggle"
            @keydown="onTriggerKeydown"
        >
            <span class="app-date-value">{{ displayValue }}</span>
            <span class="app-date-calendar">
                <IconCalendar class="app-date-calendar-icon" />
            </span>
        </button>

        <Teleport to="body">
            <Transition name="popup-fade">
                <div
                    v-if="open"
                    ref="popupRef"
                    class="app-date-popup"
                    role="dialog"
                    aria-label="选择日期"
                    :style="{
                        left: `${popupStyle.left}px`,
                        top: `${popupStyle.top}px`,
                        width: `${POPUP_WIDTH}px`,
                        visibility: popupStyle.visibility
                    }"
                >
                    <!-- 月份切换 -->
                    <div class="date-head">
                        <button
                            class="date-nav"
                            type="button"
                            title="上个月"
                            aria-label="上个月"
                            @click="shiftMonth(-1)"
                        >
                            <IconChevronLeft class="date-nav-icon" />
                        </button>
                        <span class="date-title">{{ monthLabel }}</span>
                        <button
                            class="date-nav"
                            type="button"
                            title="下个月"
                            aria-label="下个月"
                            @click="shiftMonth(1)"
                        >
                            <IconChevronRight class="date-nav-icon" />
                        </button>
                    </div>

                    <!-- 星期表头 -->
                    <div class="date-week">
                        <span v-for="day in WEEKDAYS" :key="day" class="date-weekday">{{
                            day
                        }}</span>
                    </div>

                    <!-- 日期网格 -->
                    <div class="date-grid" role="grid">
                        <button
                            v-for="cell in cells"
                            :key="cell.date"
                            type="button"
                            class="date-cell"
                            :class="{
                                'is-out': !cell.inMonth,
                                'is-today': cell.isToday,
                                'is-selected': cell.isSelected,
                                'is-cursor': cell.date === cursorStr
                            }"
                            :aria-label="cell.date"
                            @click="pickDate(cell)"
                        >
                            {{ cell.date.slice(8) }}
                        </button>
                    </div>

                    <!-- 底部操作 -->
                    <div class="date-foot">
                        <button class="btn tiny ghost" type="button" @click="goToday">今天</button>
                        <button
                            v-if="modelValue"
                            class="btn tiny ghost"
                            type="button"
                            @click="clearDate"
                        >
                            清除
                        </button>
                    </div>
                </div>
            </Transition>
        </Teleport>
    </div>
</template>

<style scoped>
.app-date-picker {
    position: relative;
    display: inline-block;
    width: 100%;
}

/* 触发框：与 .field 输入框一致的扁平外观 */
.app-date-trigger {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
    height: 32px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--input-bg);
    font-family: var(--font-sans);
    font-size: 12px;
    line-height: normal;
    color: var(--ink);
    padding: 5px 34px 5px 10px;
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

.app-date-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
}

.app-date-trigger.is-empty .app-date-value {
    color: var(--ink-faint);
}

.app-date-calendar {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    color: var(--ink-soft);
    pointer-events: none;
}

.app-date-calendar-icon {
    width: 16px;
    height: 16px;
}

.app-date-trigger:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--focus-ring);
}

.app-date-trigger:not(.is-open):hover {
    border-color: var(--line-strong);
}

.app-date-trigger.is-open {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--focus-ring);
}

/* 弹层：fixed + Teleport 到 body，扁平白卡 + 细分隔线 */
.app-date-popup {
    position: fixed;
    z-index: 1000;
    background: var(--surface-raised);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: var(--shadow-card);
    padding: 10px;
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

/* 月份切换 */
.date-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
}

.date-nav {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.date-nav:hover {
    background: var(--on-surface-hover);
    color: var(--ink);
}

.date-nav-icon {
    width: 16px;
    height: 16px;
}

.date-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

/* 星期表头 */
.date-week {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    margin-bottom: 2px;
}

.date-weekday {
    text-align: center;
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--ink-faint);
    padding: 4px 0;
}

/* 日期网格 */
.date-grid {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px;
}

.date-cell {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 32px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: transparent;
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--ink);
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.date-cell:hover {
    background: var(--on-surface-hover);
}

/* 前后月补位日：淡化 */
.date-cell.is-out {
    color: var(--ink-faint);
    opacity: 0.55;
}

/* 今天：强调色文字 + 底部强调线 */
.date-cell.is-today:not(.is-selected) {
    color: var(--accent);
    font-weight: 600;
    box-shadow: inset 0 -2px 0 var(--accent);
}

/* 选中：实心强调色 */
.date-cell.is-selected {
    background: var(--accent);
    color: #fff;
    font-weight: 600;
}

/* 键盘光标：外圈强调描边 */
.date-cell.is-cursor {
    outline: 1px solid var(--accent);
    outline-offset: 1px;
}

/* 底部操作 */
.date-foot {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
}
</style>
