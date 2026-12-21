'use strict'
/**
 * 内嵌插件骨架（自带独立页面 + 可选后台服务）
 *
 * 开发步骤：
 *   1. 修改 manifest.json：key（与 __KEY__ 一致）/ name / description / page（页面入口）、
 *      permissions（声明需要的能力）、storage 权限（插件自己的设置存私有存储）
 *   2. 实现 invoke：插件页面每个动作的处理入口（页面 → 宿主 → 这里），必需
 *   3. 可选实现 activate / deactivate：需要常驻后台服务（本地进程 / 端口监听）时才写；
 *      不需要后台服务就整段删掉（宿主视为无服务，不会报错）
 *   4. 可选实现 onPageOpen / onPageClose：页面挂载 / 卸载时的回调（惰性建连、释放资源）
 *   5. 页面放在 page/ 目录，经 corex-plugin://<插件目录名>/<page> 加载；
 *      页面里引入 `corex-plugin://__sdk__/kit.js`（宿主随包提供），
 *      调动作用 kit.call(action, payload)，调宿主能力用 kit.storage /
 *      kit.files / kit.dialog / kit.clipboard / kit.shell / kit.service / kit.mcp
 *   6. 页面样式必须走宿主设计令牌：page/tokens.css 是令牌副本（事实源
 *      src/renderer/src/assets/main.css），页面里最先引入；组件样式只引用
 *      var(--xxx)，不要硬编码颜色 / 圆角 / 阴影；主题由 kit 自动注入，不要自己跟随系统
 *   7. 禁止原生控件外观：下拉用「按钮 + 自绘弹层（role=listbox）」，开关用 .switch，
 *      输入用 .field（原生 <select> / <input type=checkbox> 的外观与宿主不一致）
 *   8. 到插件管理页「导入插件」选择本目录加载，卡片上出现「打开」按钮
 *
 * 多页面：manifest 写 pages: [{ id, label, entry }]，宿主页头自动出页签；
 *         页面之间切换即换 iframe 地址，各自独立。
 * 页头外壳：manifest.ui.chrome = full（默认）/ compact / none（页面自绘头部）；
 *           ui.immersive = true 时去掉外层留白。
 * 延迟启动：manifest.autoStart = false 时不在程序启动阶段调用 activate，
 *           改为首次打开插件页面时启动。
 *
 * 可选能力：把插件能力注入 MCP 给外部 AI 使用
 *   1. invoke('mcpTools') 返回 { tools: [{ name, title, description, inputSchema }] }
 *      inputSchema 用普通 JSON Schema（object / string / number / integer / boolean / array）
 *   2. invoke('mcpCall', { name, arguments }) 执行具体工具并返回 { ok, data }
 *      建议 data 里带 text（AI 读的摘要），结构化字段放同一对象
 *   3. 页面用 kit.mcp.setEnabled(true|false) 开关（宿主持久化并刷新 MCP 工具）
 */

const { definePlugin, createLogger } = require('./plugin-sdk.js')

/** 内嵌插件定义 */
const plugin = definePlugin({
    key: '__KEY__',
    name: '插件名',
    version: '1.0.0',
    description: '一句话描述这个内嵌插件',
    type: 'embed',
    permissions: [],

    /**
     * 启动回调（可选）：程序启动时（或首次打开页面时）调用一次
     *
     * @param {object} ctx 插件上下文
     * @returns {Promise<{ok: boolean, error?: string}>} 执行结果
     */
    activate: async (ctx) => {
        ctx.log.info('插件启动，可在此拉起后台服务')
        return { ok: true }
    },

    /**
     * 停止回调（可选）：程序退出 / 禁用插件时调用一次
     *
     * @param {object} ctx 插件上下文
     */
    deactivate: async (ctx) => {
        ctx.log.info('插件停止，可在此回收后台资源')
    },

    /**
     * 页面打开回调（可选）
     *
     * @param {object} ctx 插件上下文
     */
    onPageOpen: async (ctx) => {
        ctx.log.info('插件页面已打开')
    },

    /**
     * 页面关闭回调（可选）
     *
     * @param {object} ctx 插件上下文
     */
    onPageClose: async (ctx) => {
        ctx.log.info('插件页面已关闭')
    },

    /**
     * 页面动作处理（必需）：页面发起的每次调用
     *
     * @param {{ action: string, payload: Record<string, unknown> }} request 页面动作
     * @param {object} ctx 插件上下文
     * @returns {Promise<{ok: boolean, error?: string, data?: unknown}>} 执行结果（data 回传页面）
     */
    invoke: async (request, ctx) => {
        const log = createLogger()
        const action = String(request.action || '')
        try {
            switch (action) {
                case 'status':
                    return log.ok({ ready: true })
                default:
                    return log.fail(`不支持的动作：${action}`)
            }
        } catch (error) {
            return log.fail(error instanceof Error ? error.message : String(error))
        }
    }
})

module.exports = plugin
