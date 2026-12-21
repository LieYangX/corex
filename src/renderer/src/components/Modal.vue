<!--
    通用模态弹窗
    提供遮罩、面板、标题与关闭按钮，内容与底部操作区由插槽提供
    动效：唯一可见的是面板的 genie 形变（macOS 神灯 / 漏斗，WebGL 网格）；
    遮罩不做淡入淡出（避免一次淡入盖过形变），只作为点击关闭的响应区域。
-->
<template>
    <Teleport to="body">
        <!-- Transition 只承担关闭生命周期（visible=false → 离场结束 → 通知父级卸载），
             视觉过渡已在样式里置零，不会产生淡入淡出 -->
        <Transition name="modal-fade" appear @after-leave="onAfterLeave">
            <div
                v-if="visible"
                ref="overlayRef"
                class="modal-overlay"
                :class="{
                    'is-top-anchored': props.topPercent !== undefined,
                    'is-wide': props.wide,
                    'is-genie-closing': genieClosing
                }"
                :style="
                    props.topPercent === undefined
                        ? undefined
                        : { '--modal-top': `${props.topPercent}vh` }
                "
                @pointerdown.capture="onOverlayPointerDown"
                @pointerup.capture="onOverlayPointerUp"
                @pointercancel="overlayPointerStarted = false"
                @click.self="onOverlayClick"
            >
                <div
                    ref="panelRef"
                    class="modal-panel"
                    role="dialog"
                    aria-modal="true"
                    :aria-label="title"
                    tabindex="-1"
                    @click.capture="onPanelClickCapture"
                >
                    <header class="modal-head">
                        <span class="modal-title">{{ title }}</span>
                        <button class="modal-close" title="关闭" @click="handleClose">
                            <IconX />
                        </button>
                    </header>
                    <div class="modal-body">
                        <slot />
                    </div>
                    <footer v-if="$slots.footer" class="modal-foot">
                        <!-- 确认快捷键提示：随弹窗是否含文本输入自动切换（Enter / Ctrl + Enter） -->
                        <span v-if="confirmHint" class="modal-hint">{{ confirmHint }}</span>
                        <slot name="footer" />
                    </footer>
                </div>
            </div>
        </Transition>
    </Teleport>
</template>

<script setup lang="ts">
/**
 * 通用模态弹窗
 * 提供遮罩、面板、标题与关闭按钮，内容与底部操作区由插槽提供
 * 关闭时先播放离场动画，结束后再对外派发 close（避免父级 v-if 直接卸载导致生硬消失）
 * 快捷键：Esc 关闭；确认键按弹窗内容自动切换——不含文本输入的确认类弹窗用 Enter，
 * 含文本输入的弹窗用 Ctrl / Cmd + Enter（Enter 留给输入本身，避免填写途中误提交）
 */

import { computed, onMounted, onUnmounted, ref } from 'vue'
import { createGenie, type GenieInstance } from 'genie-web'

import { getPointerOrigin, motionEnabled, prefersReducedMotion } from '../utils/motion'
import { reportRenderError } from '../api/report-error'
import { captureElementSnapshot } from '../utils/capture-element-snapshot'
import { IconX } from './icons'

/** 弹窗形变时长（毫秒）：比 macOS 原版略快，桌面应用里更利落 */
const MODAL_GENIE_DURATION = 380

/** 降级动画时长（毫秒）：快照 / WebGL 不可用时用 CSS 缩放代替形变 */
const FALLBACK_DURATION_MS = 300

/** 直接卸载型按钮的遮罩与面板淡出时长 */
const FALLBACK_LEAVE_DURATION_MS = 180

/** 非文字输入的 input 类型（判定弹窗是否需要输入文字时排除） */
const NON_TEXT_INPUT_TYPES = [
    'checkbox',
    'radio',
    'button',
    'submit',
    'reset',
    'range',
    'color',
    'file',
    'image',
    'hidden'
]

/**
 * 文本输入控件选择器
 *
 * 排除勾选 / 单选 / 按钮 / 文件等非文字输入，以及禁用状态的输入框。
 */
const TEXT_INPUT_SELECTOR = [
    'textarea',
    `input:not([disabled])${NON_TEXT_INPUT_TYPES.map((type) => `:not([type="${type}"])`).join('')}`
].join(', ')

/** 弹窗属性 */
const props = withDefaults(
    defineProps<{
        /** 弹窗标题 */
        title: string
        /** 顶部锚定百分比（0-100，单位 vh）。设置后面板距视口顶部指定百分比，默认垂直居中 */
        topPercent?: number
        /** 宽弹窗标记（如全局文件搜索）。默认常规窄弹窗 */
        wide?: boolean
        /**
         * 形变起落点
         *
         * `pointer`（默认）：从最近一次点击位置展开 / 收回；
         * `left`：固定以面板最左侧中点为起落点——插件页面调用宿主弹窗时使用，
         * 插件内容在 iframe 里点开弹窗，拿不到有意义的页面内坐标，统一从左侧起落更稳。
         */
        origin?: 'pointer' | 'left'
    }>(),
    { topPercent: undefined, wide: false, origin: 'pointer' }
)

/** 关闭事件（离场动画结束后触发） */
const emit = defineEmits<{ close: [] }>()

/** 内部可见性：关闭时先 await 收起动画，结束后再通知父级 */
const visible = ref(true)

/** 面板引用（genie 形变目标 + 键盘事件就近判断 + 焦点移入） */
const panelRef = ref<HTMLElement | null>(null)

/** 遮罩引用（多层弹窗时判断谁在最上层，决定 Esc 关谁） */
const overlayRef = ref<HTMLElement | null>(null)
let overlayPointerStarted = false

/** 只有从遮罩按下并在遮罩释放的点击才关闭弹窗。 */
function onOverlayPointerDown(event: PointerEvent): void {
    overlayPointerStarted = event.target === event.currentTarget && event.button === 0
}

function onOverlayPointerUp(event: PointerEvent): void {
    overlayPointerStarted &&= event.target === event.currentTarget
}

function onOverlayClick(): void {
    const shouldClose = overlayPointerStarted
    overlayPointerStarted = false
    if (shouldClose) handleClose()
}

/** genie 实例（面板形变执行者；形变期间由它接管可见性） */
let genie: GenieInstance | null = null
const genieClosing = ref(false)

/** 展开动画是否已开始（避免重复触发与关闭时误判） */
let shown = false

/** 是否正在播放收起动画（防止重复触发关闭、也避免拦截自己的补发点击） */
const closing = ref(false)

/**
 * 弹窗起落点（形变锚点，视口坐标）
 *
 * `origin = 'left'` 时固定取面板最左侧中点：插件页面（iframe）里点开的弹窗
 * 拿不到宿主坐标系下有意义的点击点，统一从左侧起落，方向稳定不发散。
 *
 * 默认只认「实际点击位置」：从哪个按钮被点开，就从那个点长出来、关闭时缩回
 * 那个点。不用触发元素的外接矩形——导航栏这类高元素会把起点拉成一整条边。
 * 取不到点击（键盘快捷键打开）时退回面板中心。
 *
 * @returns 锚点矩形（genie 的 origin 接受 { left, top, width, height }）
 * @author xiangwei
 */
function resolveAnchor(): { left: number; top: number; width: number; height: number } {
    const panel = panelRef.value
    if (props.origin === 'left' && panel) {
        const rect = panel.getBoundingClientRect()
        return { left: rect.left, top: rect.top + rect.height / 2, width: 0, height: 0 }
    }
    const pointer = getPointerOrigin()
    if (pointer) return { left: pointer.x, top: pointer.y, width: 0, height: 0 }
    if (panel) {
        const rect = panel.getBoundingClientRect()
        return {
            left: rect.left + rect.width / 2,
            top: rect.top + rect.height / 2,
            width: 0,
            height: 0
        }
    }
    return { left: 0, top: 0, width: 0, height: 0 }
}

/**
 * 按锚点与面板的相对位置推断漏斗开口方向（对应 Dock 栏的吸入方向）
 *
 * 锚点在面板下方 → 向下吸入（bottom，macOS Dock 默认观感）；其余同理。
 *
 * @param anchor 锚点矩形
 * @returns 形变方向
 * @author xiangwei
 */
function resolveDirection(anchor: {
    left: number
    top: number
    width: number
    height: number
}): 'top' | 'right' | 'bottom' | 'left' {
    const panel = panelRef.value
    if (!panel) return 'bottom'
    const rect = panel.getBoundingClientRect()
    const dx = anchor.left + anchor.width / 2 - (rect.left + rect.width / 2)
    const dy = anchor.top + anchor.height / 2 - (rect.top + rect.height / 2)
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left'
    return dy >= 0 ? 'bottom' : 'top'
}

/**
 * 展开面板（genie 形变）
 *
 * genie-web 的做法：先截取面板快照，再把真面板置为 visibility:hidden，
 * 用 WebGL 网格把位图从锚点展开到面板位置，结束后恢复真面板。
 *
 * @author xiangwei
 */
async function playShow(): Promise<void> {
    const panel = panelRef.value
    if (!panel || shown) return
    shown = true
    // 动效关闭或系统「减少动态效果」：跳过动效，弹窗直接出现（尊重系统偏好）
    if (!motionEnabled.value || prefersReducedMotion()) return
    panel.classList.add('is-genie-animating')
    try {
        const anchor = resolveAnchor()
        genie = createGenie({
            target: panel,
            origin: anchor,
            open: false,
            direction: resolveDirection(anchor),
            duration: MODAL_GENIE_DURATION,
            // 让网格在展开 / 收起末段逐步淡出，不让整块面板突然消失
            fadeStart: 0.55,
            // 系统「减少动态效果」时库自己跳过形变（双保险，UI 侧还查了一次）
            reducedMotion: 'auto',
            // 自建快照：内置路径只内联根节点样式，子孙拿不到 CSS 变量会整体变黑
            capture: captureElementSnapshot
        })
        await genie.show()
    } catch (error) {
        // 形变失败（WebGL 不可用 / 快照失败）不能让弹窗「没有动效」：
        // 退回 CSS 缩放展开，方向与锚点一致，观感接近但不需要快照。
        // 同时上报主进程日志（warn 级、不打扰用户），便于定位真实环境的问题。
        genie?.destroy()
        genie = null
        reportRenderError('modal-motion', error, 'warn', false)
        await playFallbackEnter(panel)
    } finally {
        panel.classList.remove('is-genie-animating')
    }
}

/**
 * 降级展开动画（快照或 WebGL 不可用时）
 *
 * 用 CSS keyframes 从锚点方向缩放展开：虽然拿不到神灯那种布料形变，
 * 但「从哪点长出来」的因果关系与主动效一致，动效不会突然消失。
 *
 * @param panel 面板元素
 * @author xiangwei
 */
async function playFallbackEnter(panel: HTMLElement): Promise<void> {
    const anchor = resolveAnchor()
    const rect = panel.getBoundingClientRect()
    // transform-origin 用百分比：锚点相对面板的位置（锚点可能在面板外，需夹住）
    const originX = rect.width > 0 ? ((anchor.left - rect.left) / rect.width) * 100 : 50
    const originY = rect.height > 0 ? ((anchor.top - rect.top) / rect.height) * 100 : 50
    panel.style.transformOrigin = `${clampPercent(originX)}% ${clampPercent(originY)}%`
    panel.classList.add('is-fallback-entering')
    await new Promise<void>((resolve) => {
        window.setTimeout(resolve, FALLBACK_DURATION_MS)
    })
    panel.classList.remove('is-fallback-entering')
    panel.style.removeProperty('transform-origin')
}

/**
 * 把百分比限制在合理区间（锚点可能落在面板外，直接算会得到极端值）
 *
 * @param value 原始百分比
 * @returns 夹在 -20~120 之间的值
 * @author xiangwei
 */
function clampPercent(value: number): number {
    if (!Number.isFinite(value)) return 50
    return Math.min(120, Math.max(-20, value))
}

/**
 * 父组件会因页脚按钮直接卸载 Modal，因此在放行点击前同步淡出遮罩与面板。
 *
 * @param panel 弹窗面板
 * @author xiangwei
 */
async function playFallbackLeave(panel: HTMLElement | null): Promise<void> {
    const overlay = overlayRef.value
    if (!panel || !overlay) return
    panel.classList.add('is-genie-animating')
    const duration = prefersReducedMotion() ? 1 : FALLBACK_LEAVE_DURATION_MS
    const timing = {
        duration,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
        fill: 'forwards' as const
    }
    const overlayAnimation = overlay.animate(
        [{ opacity: getComputedStyle(overlay).opacity }, { opacity: 0 }],
        timing
    )
    const panelAnimation = panel.animate(
        [
            {
                opacity: getComputedStyle(panel).opacity,
                transform: getComputedStyle(panel).transform
            },
            { opacity: 0, transform: 'scale(0.97) translateY(4px)' }
        ],
        timing
    )
    await Promise.all([overlayAnimation.finished, panelAnimation.finished])
    // 父组件随后会立即卸载节点，保留最终值可避免卸载前恢复成完整弹窗。
    overlay.style.opacity = '0'
    panel.style.opacity = '0'
}

/**
 * 收起面板（genie 形变）
 *
 * 注意不要在这里 destroy()：库的 destroy 会移除画布并**恢复面板 visibility**，
 * 而此时组件还没卸载（visible 仍为 true），真面板就会在收起动画结束后
 * 短暂闪一下原样。实例保留到组件卸载时由 onUnmounted 统一回收。
 *
 * @returns 收起动画结束的 Promise（无动效时立即完成）
 * @author xiangwei
 */
async function playHide(parentWillUnmount = false): Promise<void> {
    const panel = panelRef.value
    if (!genie) {
        // 页脚按钮通常会让父组件直接卸载 Modal，内部 Transition 来不及执行。
        // 仅这条路径手动淡出；× / Esc 保留给 Vue Transition，避免重复过渡。
        if (parentWillUnmount) await playFallbackLeave(panel)
        return
    }

    panel?.classList.add('is-genie-animating')
    genieClosing.value = true
    try {
        // 收起必须复用展开时那张快照（'last'）：重截图会因面板此刻已 hidden 而拿到空图，
        // 这正是「关闭时缩回一个黑块」的成因
        await genie.hide({ snapshot: 'last' })
    } catch (error) {
        console.warn('弹窗收起形变失败', error)
    } finally {
        panel?.classList.remove('is-genie-animating')
    }
}

/** 弹窗内是否含文本输入控件（有则确认键为 Ctrl / Cmd + Enter） */
const needsModifier = ref(false)

/** 弹窗内是否含主操作按钮（无则回车无动作，也不展示快捷键提示） */
const hasConfirmAction = ref(false)

/** 面板内容观察器（内容变化后重新判定确认键与提示文案） */
let contentObserver: MutationObserver | null = null

/**
 * 查找底部主操作按钮
 *
 * 优先级 primary，其次 danger（如删除确认弹窗）。
 *
 * @returns 主操作按钮（不存在返回 null）
 */
function findConfirmButton(): HTMLButtonElement | null {
    const panel = panelRef.value
    if (!panel) return null
    return panel.querySelector<HTMLButtonElement>(
        '.modal-foot .btn.primary, .modal-foot .btn.danger'
    )
}

/**
 * 判断元素是否可见
 *
 * 自身或任一祖先为 display: none / visibility: hidden 时视为不可见
 * （覆盖 v-show 隐藏的整块字段与字段本身）。
 *
 * @param el 待判断元素
 * @returns 可见时返回 true
 */
function isElementVisible(el: HTMLElement): boolean {
    let node: HTMLElement | null = el
    while (node) {
        const style = window.getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return false
        node = node.parentElement
    }
    return true
}

/**
 * 探测弹窗内是否存在可见的文本输入控件
 *
 * 勾选 / 单选 / 按钮类控件不计入；v-show 隐藏的字段也不计入。
 *
 * @returns 存在可见文本输入控件时返回 true
 */
function detectTextInput(): boolean {
    const panel = panelRef.value
    if (!panel) return false
    const inputs = panel.querySelectorAll<HTMLElement>(TEXT_INPUT_SELECTOR)
    return Array.from(inputs).some((input) => isElementVisible(input))
}

/**
 * 重新判定确认状态（挂载时与面板内容变化时调用）
 *
 * 弹窗内容会动态变化（向导切换步骤、字段按条件显隐、表单切换），
 * 因此不能只在挂载时判定一次。
 */
function syncConfirmState(): void {
    hasConfirmAction.value = findConfirmButton() !== null
    needsModifier.value = detectTextInput()
}

/** 确认快捷键提示：无主操作按钮时不展示，避免提示一个无动作的按键 */
const confirmHint = computed(() => {
    if (!hasConfirmAction.value) return ''
    return needsModifier.value ? 'Ctrl + Enter 确认' : 'Enter 确认'
})

/**
 * 触发内部关闭：先 await 面板收起形变，再置不可见（由父级在离场后销毁）
 *
 * 顺序不能反：先 v-if=false 会立刻卸载面板，genie 没有目标可截图，
 * 收起动画直接丢失（表现为「关闭没有动画」）。
 *
 * @author xiangwei
 */
async function handleClose(): Promise<void> {
    if (!visible.value) return
    await playHide()
    // 形变结束后面板仍是 hidden（库的约定），随后的 v-if 卸载不会再露出原样，
    // 不会出现「关闭后又闪一下」的现象
    visible.value = false
}

/**
 * 当前弹窗是否为最上层（叠开多个弹窗时只有最上层响应 Esc）
 *
 * 用 DOM 顺序判断：后挂载的弹窗排在 body 末尾，即最上层。
 *
 * @returns 本弹窗是最上层时返回 true
 * @author xiangwei
 */
function isTopmostModal(): boolean {
    const overlays = document.querySelectorAll('.modal-overlay')
    const self = overlayRef.value
    if (!self || overlays.length === 0) return true
    return overlays[overlays.length - 1] === self
}

/**
 * 拦截面板内的「关闭类」点击，先播完收起形变再放行
 *
 * 背景：父级普遍用 `v-if` 直接卸载弹窗（取消按钮、确认按钮都这样），
 * 组件会瞬间消失，genie 根本没机会播放收起动画——只有标题栏的 × 按钮
 * 走 handleClose 才有动画（真实反馈的 bug）。
 *
 * 做法：接管「取消 / 确认」这两个底部按钮的点击（以及带 data-modal-dismiss
 * 标记的任意元素），先 await 收起形变，再让父级原本的处理照常执行。
 * 不用阻止冒泡到父级，只延后到动画结束——父级的业务逻辑（回传取消结果、
 * 提交表单）完全不变。
 *
 * @param event 点击事件
 * @author xiangwei
 */
function onPanelClickCapture(event: MouseEvent): void {
    // closing 期间（正在播放收起动画 / 正在补发点击）一律放行，否则补发的点击会
    // 再次被拦下，形成「永远等不到第二次点击」的死循环——之前就因此卡死过。
    if (!visible.value || closing.value) return
    const target = event.target as HTMLElement | null
    if (!target) return
    const trigger = findDismissTrigger(target)
    if (!trigger) return

    // 捕获阶段拦下本次点击（此时按钮自身的处理还没执行，父级尚未卸载弹窗），
    // 等收起形变播完再把点击补发一次
    event.stopPropagation()
    event.preventDefault()
    closing.value = true
    void (async () => {
        try {
            await playHide(true)
        } catch {
            // 形变失败也必须放行点击，否则弹窗会「点不动」
        }
        // 补发点击：closing 仍为 true，所以不会再进拦截，直接执行父级逻辑。
        // 复位放到下一个宏任务，确保这次点击的整条事件链都已走完。
        try {
            trigger.click()
        } finally {
            window.setTimeout(() => {
                closing.value = false
            }, 0)
        }
    })()
}

/**
 * 判断点击目标是否为「关闭弹窗」的触发器
 *
 * 识别底部操作区的按钮：主操作（primary / danger）与取消（ghost）
 * 都会让父级关闭弹窗，因此都要先播完收起形变。
 *
 * @param target 点击目标元素
 * @returns 需要延后放行的按钮（不在关闭类按钮上时返回 null）
 * @author xiangwei
 */
function findDismissTrigger(target: HTMLElement): HTMLElement | null {
    const explicit = target.closest<HTMLElement>('[data-modal-dismiss]')
    if (explicit) return explicit
    const button = target.closest<HTMLButtonElement>('.modal-foot button')
    // 复制和分步保存等操作不会关闭弹窗，不播放收起动画。
    if (!button || button.disabled || button.hasAttribute('data-modal-keep-open')) return null
    return button
}

/**
 * 离场动画结束：通知父级销毁组件
 */
function onAfterLeave(): void {
    emit('close')
}

/**
 * 键盘快捷键：Esc 关闭弹窗；确认键触发底部主按钮
 *
 * 确认键分两档：不含文本输入的确认类弹窗直接用 Enter；
 * 含文本输入的弹窗用 Ctrl / Cmd + Enter，Enter 留给输入本身
 * （单行输入框内阻止表单隐式提交，多行文本域内保留换行）。
 *
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
    if (!visible.value) return
    const target = event.target as HTMLElement | null

    // Esc 不要求焦点在面板内：焦点常落在插件 iframe、标题栏按钮或 body 上，
    // 若也做 contains 判断，用户按 Esc 会毫无反应（真实反馈过的 bug）。
    // 但只响应最上层弹窗，避免多个弹窗叠开时一起关掉。
    if (event.key === 'Escape') {
        // 弹窗内下拉菜单（AppSelect 已 Teleport 到 body）打开时，Esc 优先关闭菜单，保留弹窗
        if (document.querySelector('.app-select-menu')) return
        if (!isTopmostModal()) return
        event.preventDefault()
        void handleClose()
        return
    }

    // 确认键仍只在面板内生效（避免弹出弹窗后按 Enter 误触发别的按钮）
    if (!panelRef.value || !panelRef.value.contains(target)) return
    if (event.key !== 'Enter') return
    // 中文输入法组合中（候选词确认）不拦截，避免打断输入
    if (event.isComposing) return
    const confirmBtn = findConfirmButton()
    // 无默认按钮或已禁用：不拦截
    if (!confirmBtn || confirmBtn.disabled) return
    // 普通 Enter 在按钮上保留原生行为；Ctrl / Cmd + Enter 仍作为确认快捷键处理。
    if (target?.matches('button') && !event.ctrlKey && !event.metaKey) return

    // 含文本输入的弹窗：Enter 留给输入本身，Ctrl / Cmd + Enter 才确认
    if (needsModifier.value) {
        if (!(event.ctrlKey || event.metaKey)) {
            // 单行输入框内阻止表单隐式提交（文本域保留换行，不拦截）
            if (target?.tagName !== 'TEXTAREA') event.preventDefault()
            return
        }
        event.preventDefault()
        confirmBtn.click()
        return
    }

    // 纯确认类弹窗（无文本输入）：Enter 直接确认
    event.preventDefault()
    confirmBtn.click()
}

onMounted(() => {
    document.addEventListener('keydown', onKeydown)
    const panel = panelRef.value
    if (!panel) return
    const previouslyFocused = document.activeElement
    // 先判定一次，随后随内容变化实时更新（向导切步骤、字段条件显隐等）
    syncConfirmState()
    contentObserver = new MutationObserver(syncConfirmState)
    contentObserver.observe(panel, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'disabled', 'type']
    })
    // 触发面板的 genie 展开形变（截图 → WebGL 网格 → 从锚点展开到位）
    void playShow().then(() => {
        if (
            !visible.value ||
            closing.value ||
            genieClosing.value ||
            panelRef.value !== panel ||
            !panel.isConnected ||
            !isTopmostModal()
        ) {
            return
        }
        const activeElement = document.activeElement
        if (
            activeElement !== document.body &&
            activeElement !== previouslyFocused &&
            activeElement !== panel
        ) {
            return
        }
        const canFocus = (element: HTMLElement): boolean =>
            !element.matches(
                ':disabled, input[readonly], textarea[readonly], input[type="hidden"]'
            ) &&
            !element.closest('[inert]') &&
            (element.tabIndex >= 0 ||
                element.hasAttribute('tabindex') ||
                element.isContentEditable) &&
            element.checkVisibility() &&
            isElementVisible(element)
        const target =
            Array.from(panel.querySelectorAll<HTMLElement>('[autofocus]')).find(canFocus) ??
            Array.from(panel.querySelectorAll<HTMLElement>(TEXT_INPUT_SELECTOR)).find(canFocus) ??
            panel
        target.focus()
    })
})

onUnmounted(() => {
    document.removeEventListener('keydown', onKeydown)
    contentObserver?.disconnect()
    contentObserver = null
    genie?.destroy()
    genie = null
})
</script>

<style scoped>
.modal-overlay {
    position: fixed;
    inset: 0;
    background: var(--overlay);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 50;
    padding: 24px;
}

/* 顶部锚定：面板距视口顶部指定百分比（--modal-top，默认 30vh），
   用于文件搜索弹窗等需要贴近顶部展开的浮层 */
.modal-overlay.is-top-anchored {
    align-items: flex-start;
}

.modal-overlay.is-top-anchored .modal-panel {
    margin-top: var(--modal-top, 30vh);
}

.modal-panel {
    background: var(--surface-raised);
    border: 1px solid var(--line);
    border-radius: var(--radius-board);
    box-shadow: var(--shadow);
    /* 常规弹窗宽度：固定窄宽（520px），小屏按视口收缩；宽弹窗由 .is-wide 覆盖 */
    width: min(520px, 92vw);
    max-height: 82vh;
    display: flex;
    flex-direction: column;
    /* 内容增减（搜索结果列表、tab 切换等）时高度平滑过渡（quick 档：快且不突兀）。
       面板自身的开关不做 CSS 过渡：形变由 genie-web 的 WebGL 网格接管。 */
    transition: height var(--dur-quick) var(--ease-motion);
}

/* 宽弹窗（如全局文件搜索）：默认占视口 70%，仅宽弹窗使用 */
.modal-overlay.is-wide .modal-panel {
    width: 70vw;
}

/* 窗口最大化时宽弹窗收窄为视口 50% */
html[data-window-maximized='true'] .modal-overlay.is-wide .modal-panel {
    width: 50vw;
}

/* 被程序化聚焦（快捷键监听用）时隐藏默认轮廓，避免多余焦点框 */
.modal-panel:focus {
    outline: none;
}

/* 降级展开动画：快照 / WebGL 不可用时替代神灯形变，
   从 transform-origin（脚本按锚点写入）缩放展开，保证任何时候都有动效 */
.is-fallback-entering {
    animation: modal-fallback-enter 300ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes modal-fallback-enter {
    from {
        opacity: 0;
        transform: scale(0.86);
    }
    to {
        opacity: 1;
        transform: scale(1);
    }
}

.modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--line);
}

.modal-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0;
}

.modal-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.modal-close:hover {
    background: var(--on-surface-hover);
    color: var(--ink);
}

.modal-body {
    padding: 16px;
    overflow-x: hidden;
    overflow-y: auto;
    scrollbar-gutter: stable;
}

/* 隐藏滚动条但保留槽位，避免动画前后正文因可用宽度变化而重新换行。 */
.modal-panel.is-genie-animating .modal-body,
.modal-overlay.modal-fade-enter-active .modal-body,
.modal-overlay.modal-fade-leave-active .modal-body {
    overflow: hidden;
}

.modal-panel :deep(.btn) {
    white-space: nowrap;
}

.modal-foot {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 10px;
    padding: 12px 16px;
    border-top: 1px solid var(--line);
}

/* 确认快捷键提示：靠左放置，与右侧按钮拉开距离 */
.modal-hint {
    margin-right: auto;
    align-self: center;
    font-size: 12px;
    color: var(--ink-faint);
    white-space: nowrap;
}
</style>
