<template>
    <div class="more-actions-root">
        <button
            type="button"
            class="btn tiny ghost more-actions-trigger"
            :popovertarget="panelId"
            @click.stop
        >
            <IconDotsHorizontal aria-hidden="true" />
            更多操作
        </button>
        <div
            :id="panelId"
            ref="panel"
            popover="auto"
            class="popover-panel more-actions-popover"
            @click.capture="closeAfterAction"
            @click.stop
        >
            <slot />
        </div>
    </div>
</template>

<script setup lang="ts">
import { useId, useTemplateRef } from 'vue'
import { IconDotsHorizontal } from './icons'

const panelId = useId()
const panel = useTemplateRef('panel')

/** 先收起菜单，再由菜单项执行操作，避免覆盖后续弹窗的焦点。 */
function closeAfterAction(event: MouseEvent): void {
    if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) {
        panel.value?.hidePopover()
    }
}
</script>

<style scoped>
.more-actions-root {
    display: inline-flex;
    flex-shrink: 0;
}

.more-actions-trigger {
    white-space: nowrap;
}

.more-actions-trigger:has(+ :popover-open) {
    background: var(--surface-pressed);
    border-color: var(--line-strong);
}

.more-actions-popover {
    position-area: bottom span-left;
    position-try-fallbacks:
        flip-block,
        flip-inline,
        flip-block flip-inline;
    justify-self: end;
    margin: 4px 0;
    width: max-content;
    min-width: 132px;
}

.more-actions-popover:not(:popover-open) {
    display: none;
}

:slotted(.popover-item) {
    flex-shrink: 0;
    white-space: nowrap;
}

.more-actions-popover :deep(svg) {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}

:slotted(.popover-item.is-danger:not(:disabled)) {
    color: var(--danger);
}

html[data-motion='off'] .more-actions-popover {
    animation: none;
}
</style>
