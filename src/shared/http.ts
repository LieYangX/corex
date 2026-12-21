/**
 * HTTP 传输配置
 * 开发环境允许用浏览器直接打开前端时，渲染进程通过本地 HTTP 服务直连主进程业务能力
 */

/** 本地 HTTP API 服务端口（仅开发环境开启） */
export const HTTP_API_PORT = 43110

/** 本地 HTTP API 服务基础地址 */
export const HTTP_API_BASE = `http://127.0.0.1:${HTTP_API_PORT}`
