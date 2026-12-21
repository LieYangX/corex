/**
 * 渲染进程路由
 *
 * 使用 Hash 模式（Electron 以 file:// 加载构建产物，Hash 模式无需服务端支持）。
 * 一级导航页（工作台 / 任务 / 文件 / 流程 / 插件）为常驻页签，
 * 二级子页面（任务详情 / 流程编辑器 / 测试运行）为独立路由，
 * 由 App.vue 统一通过 KeepAlive 缓存一级页签状态。
 */

import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
// 首屏路由（工作台）静态引入：启动直出首屏，不再多一次分包请求；其余页面按路由懒加载。
// 首屏因此不必下载 / 解析文件页（CodeMirror）、知识库、记忆等重量级依赖，
// 首屏包体积从「全量页面」降到「外壳 + 工作台」，是启动时间的主要优化点。
// 懒加载写法为路由对象内联 `() => import(...)`（vue-router 官方推荐，KeepAlive 兼容）
import HomeView from '../views/HomeView.vue'

/** 路由表 */
export const routes: RouteRecordRaw[] = [
    { path: '/', name: 'home', component: HomeView },
    {
        path: '/tasks',
        name: 'task-list',
        component: () => import('../views/TaskListView.vue')
    },
    {
        path: '/tasks/:id',
        name: 'task-detail',
        component: () => import('../views/TaskDetailView.vue'),
        props: (route) => ({ taskId: Number(route.params.id) })
    },
    { path: '/todos', name: 'todo-list', component: () => import('../views/TodoView.vue') },
    { path: '/files', name: 'files', component: () => import('../views/FileView.vue') },
    { path: '/flows', name: 'flow-list', component: () => import('../views/FlowListView.vue') },
    { path: '/flows/run', name: 'flow-run', component: () => import('../views/RunView.vue') },
    {
        path: '/flows/:id/edit',
        name: 'flow-editor',
        component: () => import('../views/FlowEditorView.vue'),
        props: (route) => ({ flowId: Number(route.params.id) })
    },
    { path: '/plugins', name: 'plugin', component: () => import('../views/PluginView.vue') },
    {
        // 内嵌插件页签工作区（二级页面）：多个插件页面同时挂载，?key= 表示要激活的页签。
        // 路径固定（不含插件 key），保证同一实例内切换插件时页面不重建、状态不丢失。
        path: '/plugins/pages',
        name: 'plugin-page',
        component: () => import('../views/PluginPagesView.vue')
    },
    {
        // 旧地址兼容：/plugins/:key/page → /plugins/pages?key=:key
        path: '/plugins/:key/page',
        redirect: (to) => ({ name: 'plugin-page', query: { key: String(to.params.key) } })
    },
    {
        path: '/transfer',
        name: 'transfer',
        component: () => import('../views/TransferView.vue')
    },
    {
        // 插件独立窗口（主进程创建的新窗口加载此页）：窗口内只显示插件内容，
        // 应用外壳（标题栏 / 左侧导航）在该路由下不渲染
        path: '/plugin-window',
        name: 'plugin-window',
        component: () => import('../views/PluginWindowView.vue')
    },
    { path: '/kb', name: 'kb', component: () => import('../views/KbView.vue') },
    {
        path: '/knowledge-memory',
        name: 'knowledge-memory',
        component: () => import('../views/KnowledgeMemoryView.vue')
    },
    {
        path: '/memories',
        name: 'memory',
        component: () => import('../views/MemoryView.vue')
    },
    { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue') }
]

/** 路由实例 */
export const router = createRouter({
    history: createWebHashHistory(),
    routes
})
