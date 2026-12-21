import { createMermaid } from '@mermaid-js/mermaid-base'
import { flowchart } from '@mermaid-js/diagram-flowchart'
import type { ThemeMode } from './theme'

const mermaid = createMermaid()
mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    flowchart: { useMaxWidth: false }
})
const ready = mermaid.registerPlugins([flowchart])

/** 将 Mermaid 流程图渲染成静态 SVG，不绑定图中的链接和交互。 */
export async function renderFlowchart(source: string, mode: ThemeMode): Promise<string> {
    await ready
    const theme = mode === 'system' ? 'auto' : mode === 'dark' ? 'dark' : 'default'
    const { svg } = await mermaid.render('md-flowchart', source, { config: { theme } })
    return svg
}
