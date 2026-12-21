/**
 * 网络请求记录器（XHR/fetch 抓包，环形缓冲，纯逻辑可单测）
 *
 * browser.service 在页面挂载时把 request/response/requestfailed 事件写入本记录器，
 * browser_network 工具按条件查询；响应体仅对 XHR/fetch 主动捕获（截断保存）。
 */

/** 单条网络请求记录 */
export interface NetworkRecord {
    /** 自增编号（查询结果定位用） */
    id: number
    /** HTTP 方法 */
    method: string
    /** 完整地址 */
    url: string
    /** 状态码（未完成 / 失败为 0） */
    status: number
    /** 是否成功（2xx） */
    ok: boolean
    /** 资源类型（xhr / fetch / document / script…） */
    resourceType: string
    /** 开始时间（毫秒时间戳） */
    startedAt: number
    /** 耗时（毫秒） */
    durationMs: number
    /** 请求体（postData，截断） */
    postData?: string
    /** 响应体（JSON / 文本，截断；仅 includeBody 查询返回） */
    responseBody?: string
    /** 失败原因（requestfailed 事件） */
    failed?: string
}

/** 抓包查询参数 */
export interface NetworkQuery {
    /** URL 过滤：子串或 /正则/ */
    filter?: string
    /** 方法过滤（大小写不敏感） */
    method?: string
    /** 资源类型过滤（xhr / fetch / document…） */
    resourceType?: string
    /** 返回条数上限（默认 50，最大 500） */
    limit?: number
    /** 是否携带请求体 / 响应体（默认 false，省 token） */
    includeBody?: boolean
}

/** 默认查询条数上限 */
export const NETWORK_QUERY_LIMIT = 50

/** 单条请求体 / 响应体保存上限（字符） */
export const NETWORK_BODY_LIMIT = 20000

/**
 * URL 过滤匹配（子串或 /正则/；空过滤恒真）
 *
 * @param url 请求地址
 * @param filter 过滤表达式
 * @returns 是否匹配
 */
export function matchNetworkFilter(url: string, filter?: string): boolean {
    const trimmed = filter?.trim()
    if (!trimmed) {
        return true
    }
    const regexMatch = trimmed.match(/^\/(.+)\/$/)
    if (regexMatch) {
        try {
            return new RegExp(regexMatch[1], 'i').test(url)
        } catch {
            // 非法正则退回子串匹配
            return url.toLowerCase().includes(trimmed.toLowerCase())
        }
    }
    return url.toLowerCase().includes(trimmed.toLowerCase())
}

/** 网络记录环形缓冲（超容量丢弃最旧记录） */
export class NetworkRecorder {
    /** 记录列表（按时间顺序） */
    private records: NetworkRecord[] = []
    /** 下一个记录编号 */
    private nextId = 1

    /**
     * 创建记录器
     *
     * @param capacity 容量上限（默认 1000）
     */
    constructor(private readonly capacity = 1000) {}

    /**
     * 追加一条记录（编号自动分配）
     *
     * @param record 记录内容（不含 id）
     */
    push(record: Omit<NetworkRecord, 'id'>): void {
        this.records.push({ ...record, id: this.nextId })
        this.nextId += 1
        if (this.records.length > this.capacity) {
            this.records.splice(0, this.records.length - this.capacity)
        }
    }

    /**
     * 按条件查询（后进的记录优先返回，体字段按需裁剪）
     *
     * @param query 查询参数
     * @returns 记录列表
     */
    query(query: NetworkQuery = {}): NetworkRecord[] {
        const limit = Math.min(Math.max(query.limit ?? NETWORK_QUERY_LIMIT, 1), 500)
        return this.records
            .filter((record) => matchNetworkFilter(record.url, query.filter))
            .filter(
                (record) =>
                    !query.method || record.method.toLowerCase() === query.method.toLowerCase()
            )
            .filter((record) => !query.resourceType || record.resourceType === query.resourceType)
            .slice(-limit)
            .map((record) =>
                query.includeBody
                    ? record
                    : { ...record, postData: undefined, responseBody: undefined }
            )
    }

    /** 当前记录数 */
    size(): number {
        return this.records.length
    }

    /** 清空记录 */
    clear(): void {
        this.records = []
    }
}
