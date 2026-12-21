<script setup lang="ts">
import { ref, watch } from 'vue'
import { themeMode } from '../../utils/theme'

const props = defineProps<{ source: string }>()
const image = ref('')
const failed = ref(false)

watch(
    [() => props.source, themeMode],
    async ([source, theme], _previous, onCleanup) => {
        let stale = false
        onCleanup(() => (stale = true))
        failed.value = false
        image.value = ''
        try {
            const { renderFlowchart } = await import('../../utils/markdown-flowchart')
            const svg = await renderFlowchart(source, theme)
            // SVG 仅作为图片加载，不把文档生成的标记注入页面。
            if (!stale) image.value = `data:image/svg+xml,${encodeURIComponent(svg)}`
        } catch (error) {
            if (!stale) {
                console.warn('Markdown 流程图渲染失败', error)
                failed.value = true
            }
        }
    },
    { immediate: true }
)
</script>

<template>
    <figure class="md-flowchart">
        <img
            v-if="image"
            class="flowchart-image"
            :src="image"
            alt="Mermaid 流程图"
            draggable="false"
        />
        <template v-else>
            <p v-if="failed" role="status">暂无法渲染流程图，以下是原始内容。</p>
            <pre><code>{{ props.source }}</code></pre>
        </template>
    </figure>
</template>

<style scoped>
.md-flowchart {
    margin: 0.9em 0;
    overflow-x: auto;
}

.md-flowchart > .flowchart-image {
    display: block;
    max-width: none;
    margin: 0 auto;
}
</style>
