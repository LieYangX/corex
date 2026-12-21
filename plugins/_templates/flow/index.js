'use strict'
/**
 * 流程插件骨架（绑定流程节点事件，随流程推进执行）
 *
 * 开发步骤：
 *   1. 修改 manifest.json：key / name / description / permissions / paramsSchema
 *   2. 实现 handle：事件载荷含 event（节点事件）/ node / flow / run（数据袋）/ binding（参数与失败策略）
 *   3. 返回 { ok: true, data? } 表示成功；{ ok: false, error } 失败（按绑定失败策略决定继续 / 中止）
 *   4. 插件管理页「导入插件」加载后，在流程编辑器节点事件上绑定即可
 *
 * 数据传递：绑定参数自动写入运行上下文，后续节点可用 {{context.<节点key>.<序号>.<参数key>}} 读取。
 */

const { definePlugin, createLogger } = require('./plugin-sdk.js')

/** 流程插件定义 */
const plugin = definePlugin({
    key: '__KEY__',
    name: '插件名',
    version: '1.0.0',
    description: '一句话描述这个流程插件',
    type: 'flow',
    permissions: [],

    /**
     * 事件处理：绑定节点事件触发时被调用
     *
     * @param {object} event 事件载荷（event / node / flow / run / binding）
     * @param {object} ctx 插件上下文（能力面全开放，按授权挂载）
     * @returns {Promise<{ok: boolean, error?: string, data?: unknown}>} 执行结果
     */
    handle: async (event, ctx) => {
        const log = createLogger()
        try {
            const message = String(event.binding.params.message ?? '')
            if (!message.trim()) {
                return { ok: false, error: '缺少参数：消息内容' }
            }
            // 写入运行日志（可在任务详情 / 运行详情查看）
            event.run.log('info', `收到消息：${message}`)

            // 跨节点传数据：event.run.set('result', 'xxx')，后续节点 {{context.<节点key>.result}}
            return { ok: true, data: { message } }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    }
})

module.exports = plugin
