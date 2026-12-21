/**
 * Laya 推理 worker 通信协议（主进程 ↔ utilityProcess）
 */

/** 请求类型：加载模型 / 单次决策 / 模型测试 */
export type LayaWorkerRequestType = 'load' | 'decide' | 'test'

/** 原生能力测试问题（用户输入；worker 侧转成引擎 QuestionDef） */
export interface LayaTestQuestionInput {
    /** 问题类型：choice 选择 / score 打分 / noul 是否判定 */
    type: 'choice' | 'score' | 'noul'
    /** 指令文本（模型要回答的指令） */
    instructions: string
    /** 选项（choice：选项标签；score：等级描述；noul：false / true 两行描述） */
    criteria: string[]
}

/** 原生能力测试载荷（test） */
export interface LayaTestPayload {
    /** 问题列表（至少一个） */
    questions: LayaTestQuestionInput[]
    /** 上下文（可选，作为 state 原样传入） */
    context?: string
}

/** 主进程 → worker 请求 */
export interface LayaWorkerRequest {
    /** 请求编号（响应按编号配对） */
    id: number
    /** 请求类型 */
    type: LayaWorkerRequestType
    /** 载荷（按类型取值） */
    payload?: {
        /** 模型目录（load） */
        modelDir?: string
        /** 决策状态（decide） */
        state?: unknown
        /** 类型化问题（decide） */
        questions?: Record<string, unknown>
        /** 原生能力测试（test）载荷 */
        test?: LayaTestPayload
    }
}

/** worker → 主进程响应 */
export interface LayaWorkerReply {
    /** 对应请求编号 */
    id: number
    /** 是否成功 */
    ok: boolean
    /** 成功结果 */
    result?: unknown
    /** 失败信息 */
    error?: string
}
