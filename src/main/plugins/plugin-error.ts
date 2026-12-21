/**
 * 插件错误类型
 *
 * 携带错误码与触发频道，便于插件调用方与日志定位根因。
 */

/**
 * 插件调用程序能力失败时抛出的错误
 */
export class PluginError extends Error {
    /**
     * 构造插件错误
     *
     * @param message 错误信息
     * @param code 错误码（如 API_NOT_FOUND / API_CALL_FAILED / PERMISSION_DENIED）
     * @param channel 触发频道（可选）
     */
    constructor(
        message: string,
        public readonly code: string,
        public readonly channel?: string
    ) {
        super(message)
        this.name = 'PluginError'
    }
}
