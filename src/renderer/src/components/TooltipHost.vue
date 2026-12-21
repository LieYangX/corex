<template>
    <Teleport to="body">
        <div :id="tooltipId" ref="popup" class="app-tooltip" role="tooltip" popover="manual">
            <template v-if="details.length">
                <div class="tooltip-heading">
                    <span class="stat-chip">{{ details[0].label }}</span>
                    <strong>{{ details[0].value }}</strong>
                </div>
                <dl class="tooltip-details">
                    <div v-for="(detail, index) in details.slice(1)" :key="index">
                        <dt>{{ detail.label }}</dt>
                        <dd>{{ detail.value }}</dd>
                    </div>
                </dl>
            </template>
            <span v-else>{{ text }}</span>
        </div>
    </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { useRoute } from 'vue-router'

const tooltipId = `tooltip-${useId()}`
const route = useRoute()
const popup = ref<HTMLElement | null>(null)
const text = ref('')
const layout = ref<string>()
const events = new AbortController()
const viewportInset = 8
const anchorGap = 6
const hoverDelay = 350
const leaveDelay = 140
let anchor: HTMLElement | null = null
let nativeTitle: string | null = null
let fallbackLabel: string | null = null
let source: 'pointer' | 'keyboard' = 'pointer'
let timer: number | undefined

const details = computed(() =>
    layout.value === 'details'
        ? text.value.split('\n').map((line) => {
              const separator = line.indexOf('：')
              return separator < 0
                  ? { label: '', value: line }
                  : { label: line.slice(0, separator), value: line.slice(separator + 1) }
          })
        : []
)

/** 恢复临时接管的原生提示，不覆盖组件后续更新的属性。 */
function dismiss(): void {
    window.clearTimeout(timer)
    popup.value?.hidePopover()
    if (!anchor) return
    if (nativeTitle !== null && anchor.getAttribute('title') === '') {
        anchor.setAttribute('title', nativeTitle)
    }
    if (fallbackLabel !== null && anchor.getAttribute('aria-label') === fallbackLabel) {
        anchor.removeAttribute('aria-label')
    }
    const descriptions = anchor.getAttribute('aria-describedby')?.split(/\s+/)
    if (descriptions?.includes(tooltipId)) {
        const remaining = descriptions.filter((value) => value !== tooltipId)
        if (remaining.length) anchor.setAttribute('aria-describedby', remaining.join(' '))
        else anchor.removeAttribute('aria-describedby')
    }
    anchor = null
    nativeTitle = null
    fallbackLabel = null
}

/** 用同一个顶层浮层承接所有页面，尽量放在触发项下方，贴近边缘时翻转。 */
async function show(target: HTMLElement): Promise<void> {
    await nextTick()
    const element = popup.value
    if (!element || target !== anchor || !target.isConnected || element.matches(':popover-open')) {
        return
    }
    element.showPopover()
    const bounds = target.getBoundingClientRect()
    const size = element.getBoundingClientRect()
    const maxLeft = Math.max(viewportInset, window.innerWidth - size.width - viewportInset)
    const maxTop = Math.max(viewportInset, window.innerHeight - size.height - viewportInset)
    const left = bounds.left + (bounds.width - size.width) / 2
    const bottom = bounds.bottom + anchorGap
    const top = bottom <= maxTop ? bottom : bounds.top - size.height - anchorGap
    element.style.left = `${Math.max(viewportInset, Math.min(maxLeft, left))}px`
    element.style.top = `${Math.max(viewportInset, Math.min(maxTop, top))}px`
    if (source === 'keyboard') {
        const descriptions = target.getAttribute('aria-describedby')
        target.setAttribute('aria-describedby', [descriptions, tooltipId].filter(Boolean).join(' '))
    }
}

/** 委托读取 HTML 提示，普通控件继续使用 title，复杂提示可指定自己的排版。 */
function schedule(target: Element, trigger: 'pointer' | 'keyboard'): void {
    const owner = target.closest('[data-tooltip], [title]')
    if (owner === anchor && anchor) {
        if (source === 'pointer' && trigger === 'keyboard') dismiss()
        else {
            if (popup.value?.matches(':popover-open')) window.clearTimeout(timer)
            return
        }
    }
    dismiss()
    if (!(owner instanceof HTMLElement) || owner instanceof HTMLOptionElement) return
    const title = owner.getAttribute('title')
    const message = owner.dataset.tooltip ?? title
    if (!message?.trim()) return
    anchor = owner
    nativeTitle = title
    source = trigger
    text.value = message.trim()
    layout.value = owner.dataset.tooltipLayout
    if (
        title &&
        owner.matches('button, a[href], [role="button"]') &&
        !owner.matches('[aria-label], [aria-labelledby]') &&
        !owner.textContent?.trim() &&
        !owner.querySelector('img[alt]:not([alt=""]), [aria-label], [aria-labelledby]')
    ) {
        fallbackLabel = title
        owner.setAttribute('aria-label', title)
    }
    if (title !== null) owner.setAttribute('title', '')
    timer = window.setTimeout(() => void show(owner), trigger === 'keyboard' ? 0 : hoverDelay)
}

function onPointerOver(event: PointerEvent): void {
    const target = event.target
    if (!(target instanceof Element) || event.pointerType === 'touch' || event.buttons) return
    if (popup.value?.contains(target)) {
        window.clearTimeout(timer)
        return
    }
    schedule(target, 'pointer')
}

function onPointerOut(event: PointerEvent): void {
    const next = event.relatedTarget
    if (
        !anchor ||
        source !== 'pointer' ||
        (next instanceof Node && (anchor.contains(next) || popup.value?.contains(next)))
    )
        return
    if (!popup.value?.matches(':popover-open')) {
        dismiss()
        return
    }
    window.clearTimeout(timer)
    timer = window.setTimeout(dismiss, leaveDelay)
}

onMounted(() => {
    const passive = { signal: events.signal, passive: true }
    const capture = { signal: events.signal, capture: true }
    document.addEventListener('pointerover', onPointerOver, passive)
    document.addEventListener('pointerout', onPointerOut, passive)
    document.addEventListener('pointerdown', dismiss, capture)
    document.addEventListener('dragstart', dismiss, capture)
    document.addEventListener(
        'scroll',
        (event) => {
            if (event.target !== popup.value) dismiss()
        },
        capture
    )
    document.addEventListener(
        'focusin',
        (event) => {
            if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) {
                schedule(event.target, 'keyboard')
            }
        },
        capture
    )
    document.addEventListener(
        'focusout',
        (event) => {
            if (
                source === 'keyboard' &&
                event.target instanceof Node &&
                anchor?.contains(event.target)
            ) {
                dismiss()
            }
        },
        capture
    )
    document.addEventListener(
        'keydown',
        (event) => {
            if (event.key === 'Escape') dismiss()
        },
        capture
    )
    window.addEventListener('resize', dismiss, passive)
    window.addEventListener('blur', dismiss, passive)
})

watch(() => route.fullPath, dismiss)
onUnmounted(() => {
    events.abort()
    dismiss()
})
</script>

<style scoped>
.app-tooltip {
    position: fixed;
    inset: auto;
    width: max-content;
    max-width: min(480px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    margin: 0;
    padding: 8px 10px;
    overflow: auto;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--board);
    color: var(--ink);
    box-shadow: var(--shadow-card);
    font-size: 12px;
    line-height: 1.55;
    overflow-wrap: anywhere;
    white-space: pre-line;
}

.tooltip-heading {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding-bottom: 6px;
}

.tooltip-heading .stat-chip {
    flex: none;
    padding: 1px 6px;
    font-size: 11px;
}

.tooltip-details {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
    padding-top: 6px;
    border-top: 1px solid var(--line);
}

.tooltip-details > div {
    display: contents;
}

.tooltip-details dt {
    color: var(--ink-soft);
}

.tooltip-details dd {
    min-width: 0;
    margin: 0;
}

@media (prefers-reduced-motion: no-preference) {
    html:not([data-motion='off']) .app-tooltip:popover-open {
        animation: tooltip-in var(--dur-fast) var(--ease-motion);
    }
}

@keyframes tooltip-in {
    from {
        opacity: 0;
    }
    to {
        opacity: 1;
    }
}
</style>
