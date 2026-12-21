const SEGMENTED_SELECTOR = '[data-segmented]'
const ACTIVE_SELECTOR =
    '.is-active, .active, [aria-selected="true"], [aria-current="page"], [aria-checked="true"]'
const SHRINK_SCALE = '0.84'
const SHRINK_DURATION_MS = 90

interface SegmentedState {
    active: HTMLElement | null
    timer: number | null
}

export interface SegmentedIndicatorGeometry {
    x: number
    y: number
    width: number
    height: number
}

const states = new WeakMap<HTMLElement, SegmentedState>()
let initialized = false

function getActiveItem(container: HTMLElement): HTMLElement | null {
    for (const child of Array.from(container.children)) {
        if (child instanceof HTMLElement && child.matches(ACTIVE_SELECTOR)) {
            return child
        }
    }
    return null
}

export function getSegmentedIndicatorGeometry(
    containerRect: Pick<DOMRect, 'left' | 'top'>,
    activeRect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
): SegmentedIndicatorGeometry {
    return {
        x: activeRect.left - containerRect.left,
        y: activeRect.top - containerRect.top,
        width: activeRect.width,
        height: activeRect.height
    }
}

function setIndicatorGeometry(container: HTMLElement, active: HTMLElement | null): void {
    if (!active) {
        container.style.setProperty('--segmented-opacity', '0')
        return
    }

    const containerRect = container.getBoundingClientRect()
    const geometry = getSegmentedIndicatorGeometry(
        {
            left: containerRect.left + container.clientLeft,
            top: containerRect.top + container.clientTop
        },
        active.getBoundingClientRect()
    )
    container.style.setProperty('--segmented-x', `${geometry.x}px`)
    container.style.setProperty('--segmented-y', `${geometry.y}px`)
    container.style.setProperty('--segmented-width', `${geometry.width}px`)
    container.style.setProperty('--segmented-height', `${geometry.height}px`)
    container.style.setProperty('--segmented-opacity', '1')
}

function isMotionEnabled(): boolean {
    return (
        document.documentElement.dataset.motion !== 'off' &&
        !(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    )
}

function syncContainer(container: HTMLElement, animate: boolean): void {
    const active = getActiveItem(container)
    const state = states.get(container) ?? { active: null, timer: null }
    states.set(container, state)

    if (state.timer !== null) {
        window.clearTimeout(state.timer)
        state.timer = null
    }

    if (!state.active || state.active === active || !animate || !isMotionEnabled()) {
        setIndicatorGeometry(container, active)
        container.style.setProperty('--segmented-scale', '1')
        state.active = active
        return
    }

    state.active = active
    container.style.setProperty('--segmented-scale', SHRINK_SCALE)
    state.timer = window.setTimeout(() => {
        setIndicatorGeometry(container, active)
        container.style.setProperty('--segmented-scale', '1')
        state.timer = null
    }, SHRINK_DURATION_MS)
}

function syncAll(animate: boolean): void {
    document.querySelectorAll<HTMLElement>(SEGMENTED_SELECTOR).forEach((container) => {
        syncContainer(container, animate)
    })
}

/**
 * 初始化全局分段控件滑块。
 *
 * 选中项变化时先压缩滑块，再移动到新选项并恢复宽度，适配动态页签和不同按钮宽度。
 */
export function initSegmentedMotion(): void {
    if (initialized || !document.body || typeof MutationObserver === 'undefined') return
    initialized = true

    let resizeObserver: ResizeObserver | null = null

    const observeResizeTargets = (): void => {
        const observer = resizeObserver
        if (!observer) return
        document.querySelectorAll<HTMLElement>(SEGMENTED_SELECTOR).forEach((container) => {
            observer.observe(container)
            Array.from(container.children).forEach((child) => {
                if (child instanceof HTMLElement) observer.observe(child)
            })
        })
    }

    const scheduleSync = (animate: boolean): void => {
        observeResizeTargets()
        window.requestAnimationFrame(() => syncAll(animate))
    }

    if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => scheduleSync(false))
    }

    const mutationObserver = new MutationObserver(() => {
        scheduleSync(true)
    })
    mutationObserver.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'aria-current', 'aria-selected', 'aria-checked']
    })

    window.addEventListener('resize', () => scheduleSync(false))

    observeResizeTargets()
    syncAll(false)
}
