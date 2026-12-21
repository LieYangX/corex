/**
 * 主进程 / 渲染进程共享常量
 */

/** 可编辑文本文件最大字节数（超过后不进入编辑器，改用系统应用打开，防大文件拖垮前端） */
export const MAX_EDITABLE_FILE_SIZE = 10 * 1024 * 1024

/**
 * 任务工作目录标记文件名（内容 = task_id）
 *
 * 作为任务工作目录的唯一事实源：标记随目录移动 / 改名而保留，
 * 主进程据此推导 tasks.workdir 缓存（归一化校正链路），外部程序任意搬动 / 改名也能跟随。
 */
export const TASK_WORKDIR_MARKER = '.corex-task'

/**
 * 知识库自动维护的变更合并窗口（分钟）
 *
 * 文件变更不会立即触发维护：从首次变更开始计时，窗口内的后续变更合并到同一轮，
 * 窗口结束后统一转换 / 向量化，避免每次编辑保存都触发重负载。
 */
export const KB_MAINTAIN_INTERVAL_MIN = 10

/**
 * 知识库列表滚动分页每页条数（文件列表 / 文档转换列表共用）
 *
 * 主进程作为默认页大小与上限基准，渲染层按同一数值请求下一页——
 * 单一事实源，避免两边页大小不一致导致翻页重复或漏项。
 */
export const KB_LIST_PAGE_SIZE = 50

/**
 * corex-file 预览协议 scheme（主进程 protocol.handle 与渲染层 URL 生成共用）
 */
export const CORE_X_FILE_SCHEME = 'corex-file'

/**
 * corex-file 预览协议固定 host（盘符绝对路径承载段）
 *
 * URL 形态：corex-file://local/C:/Users/...（host 必须非空）。Chromium 网络栈对
 * 「authority 为空 + path 首段为盘符」（corex-file:///C:/...）的 URL 会把盘符误解析
 * 为 host（C: → host c，盘符丢失导致路径越界），显式 host 后盘符完整保留在 pathname。
 * 主进程 handler 与渲染层 corexFileUrl 必须使用同一 host。
 */
export const CORE_X_FILE_HOST = 'local'

/**
 * 内嵌插件页面协议 scheme（插件页面 iframe 与主进程静态服务共用）
 *
 * URL 形态：corex-plugin://<插件目录名>/web/index.html，
 * host 为插件目录名（主进程据此定位插件根目录并做越界校验）。
 */
export const PLUGIN_PAGE_SCHEME = 'corex-plugin'

/** 内嵌插件页面协议支持的静态资源扩展名白名单 */
export const PLUGIN_PAGE_ALLOWED_EXTENSIONS = [
    '.html',
    '.js',
    '.css',
    '.json',
    '.png',
    '.jpg',
    '.jpeg',
    '.svg',
    '.gif',
    '.webp',
    '.ico',
    '.woff',
    '.woff2',
    '.ttf',
    '.map'
]
