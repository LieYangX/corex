/**
 * Markdown 渲染 Worker
 *
 * 把大文本的 HTML 转换移出主线程：主线程提交 { id, text }，
 * Worker 转换完成后回传 { id, html }。渲染期间界面保持响应。
 */

import { renderMarkdown } from './markdown'

/** Worker 专用 self（与主线程 Window 类型区隔，只需收发消息） */
declare const self: {
    onmessage: ((event: MessageEvent<{ id: number; text: string }>) => void) | null
    postMessage: (data: { id: number; html: string }) => void
}

self.onmessage = (event: MessageEvent<{ id: number; text: string }>) => {
    const { id, text } = event.data
    const html = renderMarkdown(text)
    self.postMessage({ id, html })
}
