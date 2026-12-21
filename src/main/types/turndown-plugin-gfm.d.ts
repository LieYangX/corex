/**
 * turndown-plugin-gfm 类型声明
 * 该包未发布 @types，按实际导出补充最小类型：
 * 导出 gfm 插件函数，用于向 TurndownService 注册 GFM（表格/任务列表/围栏代码）支持。
 */
declare module 'turndown-plugin-gfm' {
    import type TurndownService from 'turndown'

    /** 注册 GFM 语法支持到指定 Turndown 实例 */
    export function gfm(service: TurndownService): void
}
