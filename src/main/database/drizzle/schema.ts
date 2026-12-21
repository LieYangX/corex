/**
 * Drizzle ORM 表结构定义
 * 集中维护应用数据库表、外键与索引约束
 */

import {
    sqliteTable,
    text,
    integer,
    index,
    uniqueIndex,
    blob,
    primaryKey
} from 'drizzle-orm/sqlite-core'
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

// ============================================================
// 应用设置表（键值对）
// ============================================================
export const settings = sqliteTable('settings', {
    key: text('key').primaryKey(),
    value: text('value'),
    created_at: text('created_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`),
    updated_at: text('updated_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

// ============================================================
// 流程引擎：流程定义（草稿，编辑工作区）
// ============================================================

/** 流程草稿：用户正在编辑的定义，发布后生成不可变版本快照 */
export const flows = sqliteTable('flows', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    status: text('status').notNull().default('draft'),
    current_version_id: integer('current_version_id'),
    enabled: integer('enabled').notNull().default(1),
    created_at: text('created_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`),
    updated_at: text('updated_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

/** 流程节点：start / end 由系统自动生成，中间节点可自由配置 */
export const flowNodes = sqliteTable(
    'flow_nodes',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        flow_id: integer('flow_id')
            .notNull()
            .references(() => flows.id, { onDelete: 'cascade' }),
        name: text('name').notNull(),
        node_type: text('node_type').notNull(),
        position: integer('position').notNull(),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        updated_at: text('updated_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [
        index('idx_flow_nodes_flow_position').on(table.flow_id, table.position),
        // 每个流程最多一个 start / end 节点（中间节点不受限）
        uniqueIndex('ux_flow_nodes_start_end')
            .on(table.flow_id, table.node_type)
            .where(sql`${table.node_type} != 'normal'`)
    ]
)

/** 节点事件：每个节点自动生成 start / end 两个事件 */
export const nodeEvents = sqliteTable(
    'node_events',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        node_id: integer('node_id')
            .notNull()
            .references(() => flowNodes.id, { onDelete: 'cascade' }),
        event_type: text('event_type').notNull(),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [uniqueIndex('ux_node_events_type').on(table.node_id, table.event_type)]
)

/** 事件插件绑定：事件按 sort_order 顺序执行绑定插件 */
export const eventPlugins = sqliteTable('event_plugins', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    event_id: integer('event_id')
        .notNull()
        .references(() => nodeEvents.id, { onDelete: 'cascade' }),
    plugin_key: text('plugin_key').notNull(),
    params: text('params').notNull().default('{}'),
    sort_order: integer('sort_order').notNull().default(0),
    on_error: text('on_error').notNull().default('abort'),
    enabled: integer('enabled').notNull().default(1),
    created_at: text('created_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`),
    updated_at: text('updated_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

/** 插件清单：镜像代码注册表，保存启停状态与插件级配置 */
export const plugins = sqliteTable('plugins', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    plugin_key: text('plugin_key').notNull().unique(),
    name: text('name').notNull(),
    version: text('version').notNull().default('1.0.0'),
    description: text('description').notNull().default(''),
    source: text('source').notNull().default('builtin'),
    /** 插件类型：flow 流程插件 / embed 内嵌插件 */
    type: text('type').notNull().default('flow'),
    config: text('config').notNull().default('{}'),
    /** 已确认授权的权限（JSON 数组，导入确认时写入；未确认的权限不挂载能力） */
    approved_permissions: text('approved_permissions').notNull().default('[]'),
    enabled: integer('enabled').notNull().default(1),
    created_at: text('created_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`),
    updated_at: text('updated_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

/** 内嵌插件私有键值存储（按插件隔离，容量受限） */
export const pluginStorage = sqliteTable(
    'plugin_storage',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        plugin_key: text('plugin_key').notNull(),
        /** 键名 */
        key: text('key').notNull(),
        /** 值（JSON 序列化文本） */
        value: text('value').notNull().default('null'),
        updated_at: text('updated_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [uniqueIndex('plugin_storage_key_idx').on(table.plugin_key, table.key)]
)

// ============================================================
// 流程引擎：版本快照（发布后不可变）
// ============================================================
/** 流程版本快照：发布草稿序列化得到，运行实例绑定它 */
export const flowVersions = sqliteTable(
    'flow_versions',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        flow_id: integer('flow_id')
            .notNull()
            .references(() => flows.id, { onDelete: 'cascade' }),
        version_no: integer('version_no').notNull(),
        name: text('name').notNull(),
        description: text('description').notNull().default(''),
        definition_json: text('definition_json').notNull(),
        publish_note: text('publish_note').notNull().default(''),
        published_at: text('published_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [uniqueIndex('ux_flow_versions_no').on(table.flow_id, table.version_no)]
)

// ============================================================
// 流程引擎：运行态（实例 + 节点记录 + 日志）
// ============================================================

/** 运行实例：一次流程执行，绑定版本快照 */
export const flowRuns = sqliteTable(
    'flow_runs',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        flow_id: integer('flow_id').notNull(),
        flow_version_id: integer('flow_version_id')
            .notNull()
            .references(() => flowVersions.id),
        status: text('status').notNull().default('running'),
        input: text('input').notNull().default('{}'),
        context: text('context').notNull().default('{}'),
        started_at: text('started_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        finished_at: text('finished_at')
    },
    (table) => [index('idx_flow_runs_flow_status').on(table.flow_id, table.status)]
)

/** 节点执行记录：基于版本快照，node_key 是快照内逻辑 id */
export const nodeRuns = sqliteTable(
    'node_runs',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        run_id: integer('run_id')
            .notNull()
            .references(() => flowRuns.id, { onDelete: 'cascade' }),
        node_key: text('node_key').notNull(),
        node_name: text('node_name').notNull(),
        status: text('status').notNull().default('running'),
        entered_at: text('entered_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        left_at: text('left_at')
    },
    (table) => [index('idx_node_runs_run').on(table.run_id)]
)

/** 插件执行日志：留痕与排查依据 */
export const runLogs = sqliteTable(
    'run_logs',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        run_id: integer('run_id')
            .notNull()
            .references(() => flowRuns.id, { onDelete: 'cascade' }),
        node_run_id: integer('node_run_id').references(() => nodeRuns.id, {
            onDelete: 'set null'
        }),
        plugin_key: text('plugin_key').notNull(),
        level: text('level').notNull().default('info'),
        message: text('message').notNull(),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_run_logs_run').on(table.run_id)]
)

// ============================================================
// 任务系统（工作台）：任务 = 流程的人工执行实例
// ============================================================

/** 任务：关联一条流程的不可变版本快照，由人工推进 / 回退驱动 */
export const tasks = sqliteTable(
    'tasks',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        title: text('title').notNull(),
        description: text('description').notNull().default(''),
        flow_id: integer('flow_id')
            .notNull()
            .references(() => flows.id, { onDelete: 'restrict' }),
        flow_version_id: integer('flow_version_id')
            .notNull()
            .references(() => flowVersions.id, { onDelete: 'restrict' }),
        status: text('status').notNull().default('pending'),
        /** 当前游标在快照节点数组中的下标（0 为启动节点） */
        current_node_index: integer('current_node_index').notNull().default(0),
        /** 父任务 ID（子任务挂到主任务下；有子任务时主任务不可删除） */
        parent_task_id: integer('parent_task_id').references((): AnySQLiteColumn => tasks.id, {
            onDelete: 'restrict'
        }),
        /** 任务工作目录（相对文件管理根目录，一等字段：创建任务时确定并自动创建） */
        workdir: text('workdir'),
        /** 任务累积的数据袋（推进时插件写入，跨节点可见） */
        context: text('context').notNull().default('{}'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        updated_at: text('updated_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        completed_at: text('completed_at')
    },
    (table) => [
        index('idx_tasks_status').on(table.status),
        index('idx_tasks_flow').on(table.flow_id),
        index('idx_tasks_parent').on(table.parent_task_id)
    ]
)

/** 任务轨迹：每次推进 / 回退记一条，含备注与起止节点 */
export const taskEvents = sqliteTable(
    'task_events',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        task_id: integer('task_id')
            .notNull()
            .references(() => tasks.id, { onDelete: 'cascade' }),
        action: text('action').notNull(),
        from_node_index: integer('from_node_index').notNull(),
        to_node_index: integer('to_node_index').notNull(),
        from_node_name: text('from_node_name').notNull(),
        to_node_name: text('to_node_name').notNull(),
        remark: text('remark').notNull().default(''),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_task_events_task').on(table.task_id)]
)

/** 任务插件执行日志：推进节点时触发插件留痕 */
export const taskLogs = sqliteTable(
    'task_logs',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        task_id: integer('task_id')
            .notNull()
            .references(() => tasks.id, { onDelete: 'cascade' }),
        task_event_id: integer('task_event_id').references(() => taskEvents.id, {
            onDelete: 'set null'
        }),
        node_key: text('node_key').notNull(),
        node_name: text('node_name').notNull(),
        /** 触发该日志的节点事件类型（start 开始事件 / end 结束事件） */
        event_type: text('event_type').notNull().default('start'),
        plugin_key: text('plugin_key').notNull(),
        level: text('level').notNull().default('info'),
        message: text('message').notNull(),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_task_logs_task').on(table.task_id)]
)

// ============================================================
// 待办系统：独立轻量个人清单（不关联流程 / 任务）
// ============================================================

/** 待办：个人清单项，含优先级与截止日期，完成时记录完成时间 */
export const todos = sqliteTable(
    'todos',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        title: text('title').notNull(),
        description: text('description').notNull().default(''),
        status: text('status').notNull().default('pending'),
        /** 优先级（low 低 / medium 中 / high 高） */
        priority: text('priority').notNull().default('medium'),
        /** 截止日期（YYYY-MM-DD，可空） */
        due_date: text('due_date'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        updated_at: text('updated_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        /** 完成时间（完成时写入，取消完成时清空） */
        completed_at: text('completed_at')
    },
    (table) => [
        index('idx_todos_status').on(table.status),
        index('idx_todos_due_date').on(table.due_date)
    ]
)

// ============================================================
// 知识库：文件向量化（扫描文本文件 → 手动向量化 → 语义检索）
// ============================================================

/**
 * 知识库文件索引状态：记录每个已向量化文件的元数据，
 * 用于文件列表展示「已索引 / 未索引 / 已过期」及增量检测。
 */
export const kbFiles = sqliteTable(
    'kb_files',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 文件绝对路径（唯一，作为向量所属的锚点） */
        file_path: text('file_path').notNull().unique(),
        /** 文件名（含扩展名，展示用） */
        file_name: text('file_name').notNull(),
        /** 文件大小（字节） */
        file_size: integer('file_size').notNull().default(0),
        /** 向量化时的文件修改时间（ISO 字符串，用于过期检测） */
        mtime: text('mtime').notNull().default(''),
        /** 切分出的文本块数量 */
        chunk_count: integer('chunk_count').notNull().default(0),
        /** 索引状态：not_indexed 未索引 / indexed 已索引 / stale 已过期（文件被改）/ skipped 已跳过 */
        status: text('status').notNull().default('indexed'),
        /** 索引范围：full 全文索引 / meta 仅元信息与摘要（表格数据、超大文件，正文不入库） */
        index_mode: text('index_mode').notNull().default('full'),
        /** 跳过原因（status = skipped 时记录，如超出大小上限），列表悬停提示用 */
        skip_reason: text('skip_reason').notNull().default(''),
        /** 上次向量化时间 */
        vectorized_at: text('vectorized_at'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        updated_at: text('updated_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_kb_files_status').on(table.status)]
)

/**
 * 知识库向量索引：每个文本块一行，仅存归一化向量（BLOB）与定位信息。
 * 文本内容拆分到 kb_chunks（行存特性下避免大文本页拖慢向量全表扫描）。
 * 检索用 sqlite-vec 的 vec_distance_cosine 在 SQL 层做余弦相似度排序。
 */
export const kbVectors = sqliteTable(
    'kb_vectors',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 所属文件绝对路径 */
        file_path: text('file_path').notNull(),
        /** 文本块在文件内的序号（从 0 起） */
        chunk_index: integer('chunk_index').notNull(),
        /** 归一化后的向量（Float32Array 序列化，维度见 kb 配置 chunk/embedding 维度） */
        embedding: blob('embedding', { mode: 'buffer' }).notNull(),
        /** 所属父段（section）序号（Parent-Child 分层；旧索引为 NULL） */
        section_index: integer('section_index'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [
        index('idx_kb_vectors_path').on(table.file_path),
        uniqueIndex('idx_kb_vectors_path_chunk').on(table.file_path, table.chunk_index)
    ]
)

/**
 * 知识库文本块内容：与 kb_vectors 一一对应（file_path + chunk_index 关联）。
 * 独立成表，避免向量检索全表扫描时读入大文本页（行存按页读取）。
 */
export const kbChunks = sqliteTable(
    'kb_chunks',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 所属文件绝对路径（与 kb_vectors 对齐） */
        file_path: text('file_path').notNull(),
        /** 文本块在文件内的序号（与 kb_vectors 对齐） */
        chunk_index: integer('chunk_index').notNull(),
        /** 文本块内容（展示命中片段用） */
        chunk_text: text('chunk_text').notNull(),
        /** 所属父段（section）序号（Parent-Child 分层，child → parent 映射；旧索引为 NULL） */
        section_index: integer('section_index'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [
        index('idx_kb_chunks_path').on(table.file_path),
        index('idx_kb_chunks_section').on(table.file_path, table.section_index),
        uniqueIndex('idx_kb_chunks_path_chunk').on(table.file_path, table.chunk_index)
    ]
)

/**
 * 知识库父段（parent）：返回 / 组装单位（Small-to-Big 的 Big）。
 * 标题级 section，默认 ≤4000 字符；检索命中 child 后聚合到 parent 返回，
 * 解决「块太碎上下文断裂」与「同文件多块冗余」两个问题（D2）。
 */
export const kbSections = sqliteTable(
    'kb_sections',
    {
        /** 所属文件绝对路径 */
        file_path: text('file_path').notNull(),
        /** 父段序号（0..n-1） */
        section_index: integer('section_index').notNull(),
        /** 父段标题（无标题为 NULL） */
        section_title: text('section_title'),
        /** 父段全文（≤4000 字符） */
        section_text: text('section_text').notNull(),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [
        primaryKey({ columns: [table.file_path, table.section_index] }),
        index('idx_kb_sections_path').on(table.file_path)
    ]
)

/**
 * 文档转换关联：记录原始 Word/Excel 文档与其转换产物 Markdown 的关联。
 * 转换后的 md 作为独立文本文件，可被知识库扫描并手动向量化检索。
 */
export const kbDocLinks = sqliteTable('kb_doc_links', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** 原始文档绝对路径（.docx / .xlsx，唯一） */
    source_path: text('source_path').notNull().unique(),
    /** 转换产物 Markdown 的绝对路径（同目录同名 .md） */
    md_path: text('md_path').notNull(),
    /** 原始文档扩展名（小写，'.docx' / '.xlsx'，展示用） */
    source_ext: text('source_ext').notNull(),
    /** 转换时的源文档修改时间（检测源文档被修改后需要重新转换） */
    source_mtime: text('source_mtime').notNull().default(''),
    /** 最后一次转换时间 */
    converted_at: text('converted_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

/**
 * 文档转换失败记录：转换失败的源文档不再每轮自动重试。
 *
 * 源文档 mtime 与记录一致 → 视为「转换失败」状态，自动维护跳过；
 * 文件被修改（mtime 变化）后记录失效，下一轮重新尝试；手动转换始终强制重试。
 */
export const kbConvertFailures = sqliteTable('kb_convert_failures', {
    /** 源文档绝对路径（主键） */
    source_path: text('source_path').primaryKey(),
    /** 源文档文件名（列表展示用，避免每次 re-stat） */
    file_name: text('file_name').notNull(),
    /** 失败时的源文档修改时间（检测源文档被修改后自动失效） */
    source_mtime: text('source_mtime').notNull().default(''),
    /** 失败原因（错误信息，截断后落库） */
    error: text('error').notNull().default(''),
    /** 失败时间 */
    failed_at: text('failed_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

// ============================================================
// RAG 检索增强：点击计数 + 检索结果缓存
// ============================================================

/**
 * 知识库结果点击计数：三因子重排的点击因子（γ 项）数据源（v2.2 兼容保留）。
 * 点击平滑公式 + 封顶抑制马太效应；无记录 = 0 次（仅时间与相关度竞争）。
 * v3.0 起新埋点写入 kb_feedback（带衰减），本表仅兼容旧调用。
 */
export const kbClicks = sqliteTable('kb_clicks', {
    /** 文件绝对路径（主键，与 kb_files.file_path 对齐） */
    file_path: text('file_path').primaryKey(),
    /** 累计点击次数（检索结果卡打开文件即 +1，fire-and-forget） */
    click_count: integer('click_count').notNull().default(0),
    /** 最近点击时间 */
    updated_at: text('updated_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

/**
 * 知识库反馈事件流（v3.0：替代 kb_clicks 作为点击因子数据源）。
 * 点击 / 停留 / 跳过 / 显式反馈统一落库，按事件时间半衰衰减计数（D15 修复）。
 */
export const kbFeedback = sqliteTable(
    'kb_feedback',
    {
        /** 自增主键 */
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 文件绝对路径 */
        file_path: text('file_path').notNull(),
        /** 事件类型：click / dwell / skip / helpful / unhelpful */
        event_type: text('event_type').notNull(),
        /** 停留时长（毫秒，click / dwell 事件） */
        dwell_ms: integer('dwell_ms'),
        /** 事件时间 */
        event_at: text('event_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [
        index('idx_kb_feedback_path').on(table.file_path),
        index('idx_kb_feedback_type').on(table.event_type)
    ]
)

/**
 * 知识库语义缓存：近似问句命中（GPTCache 思路，v3.0）。
 * 新查询与缓存 query 向量余弦 ≥ 阈值（0.95）直接返回缓存结果，只吸收
 * 「换说法问同一问题」的重复计算；独立小容量（默认 200 条）。
 */
export const kbSemanticCache = sqliteTable(
    'kb_semantic_cache',
    {
        /** 缓存键（哈希，主键） */
        cache_key: text('cache_key').primaryKey(),
        /** 归一化查询文本（去重 / 调试用） */
        query_text: text('query_text').notNull(),
        /** 查询向量（Float32Array 序列化，近似命中判定用） */
        query_embedding: blob('query_embedding', { mode: 'buffer' }).notNull(),
        /** 完整检索结果 JSON */
        payload_json: text('payload_json').notNull(),
        /** 创建时间（TTL 判断与 LRU 淘汰依据） */
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_kb_semantic_cache_created').on(table.created_at)]
)

/**
 * 知识库检索结果缓存：命中即返回（TTL 内零计算），SQLite 持久化重启不丢。
 * 键 = 归一化查询 + mode + display + top + 环节开关 + 配置指纹；
 * 容量按 created_at 淘汰最旧（LRU 语义），索引变更（向量化 / 清空 / 维护完成）整表清空。
 */
export const kbSearchCache = sqliteTable(
    'kb_search_cache',
    {
        /** 缓存键（哈希，主键） */
        cache_key: text('cache_key').primaryKey(),
        /** 完整检索结果 JSON */
        payload_json: text('payload_json').notNull(),
        /** 创建时间（TTL 判断与 LRU 淘汰依据） */
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_kb_search_cache_created').on(table.created_at)]
)

/**
 * 首页快捷启动程序：点击一键打开（路径为系统对话框选择 / 已安装列表选择 / 手动输入），
 * SQLite 持久化重启不丢；path 唯一（同一程序不重复添加）。
 */
export const launchPrograms = sqliteTable('launch_programs', {
    /** 自增主键 */
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** 展示名称（无 .lnk 后缀等） */
    name: text('name').notNull(),
    /** 程序绝对路径（.exe / .lnk，唯一） */
    path: text('path').notNull().unique(),
    /** 创建时间 */
    created_at: text('created_at')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

// ============================================================
// AI 记忆：跨会话长期记忆（记忆 ↔ 知识库平级，复用同一向量引擎）
// ============================================================

/**
 * AI 记忆本体：一条一个原子事实（短文本），带类型 / 重要度 / 生命周期。
 * 与知识库平级：知识库存「文档知识」，记忆库存「交互经验」，
 * 检索用同一套 sqlite-vec 余弦 + FTS5 trigram + RRF 融合模式。
 */
export const aiMemories = sqliteTable(
    'ai_memories',
    {
        /** 自增主键 */
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 记忆类型：fact / preference / knowledge / task_state / episode / reminder */
        type: text('type').notNull().default('fact'),
        /** 记忆内容（中文，一条一个原子事实） */
        content: text('content').notNull(),
        /** 重要度 1-10（检索加权，默认 5） */
        importance: integer('importance').notNull().default(5),
        /** 临时记忆的过期时长（小时），永久记忆为 null */
        ttl_hours: integer('ttl_hours'),
        /** 具体过期时间（写入时按 ttl_hours 计算） */
        expires_at: text('expires_at'),
        /** 来源：manual 手动 / ai AI 写入 / task 任务 / flow 流程 / kb 知识库 */
        source: text('source').notNull().default('manual'),
        /** 来源对象 id（如任务 id / 流程 id，可空） */
        source_id: text('source_id'),
        /** 关联知识库文件路径（记忆↔文档 双向链接，可空） */
        link_path: text('link_path'),
        /** 适用项目标识，空串为全局，空值为未指定 */
        project_key: text('project_key'),
        /** 被召回次数（LRU 遗忘依据） */
        access_count: integer('access_count').notNull().default(0),
        /** 上次被召回时间 */
        last_access_at: text('last_access_at'),
        /** active 生效 / archived 归档 / forgotten 已遗忘（软删） */
        status: text('status').notNull().default('active'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`),
        updated_at: text('updated_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [
        index('idx_ai_memories_type').on(table.type),
        index('idx_ai_memories_status').on(table.status),
        index('idx_ai_memories_source').on(table.source, table.source_id)
    ]
)

/**
 * 记忆向量：一条记忆一个向量（记忆短，无需分块），
 * 归一化后参与 sqlite-vec 余弦检索（与 kb_vectors 同模式）。
 */
export const memVectors = sqliteTable(
    'mem_vectors',
    {
        /** 自增主键 */
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 所属记忆 id（级联删除） */
        memory_id: integer('memory_id')
            .notNull()
            .references(() => aiMemories.id, { onDelete: 'cascade' }),
        /** 归一化向量（复用 embed()，512 维 Float32Array 序列化） */
        embedding: blob('embedding', { mode: 'buffer' }).notNull(),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_mem_vectors_memory').on(table.memory_id)]
)

// ============================================================
// 局域网传输：手机 ↔ 电脑 互传文件 / 剪贴板 / 文字
// ============================================================

/**
 * 传输设备：手机浏览器首次访问时在 localStorage 生成 deviceId，
 * 之后每个请求以请求头携带，作为无账号体系下的设备身份。
 */
export const transferDevices = sqliteTable('transfer_devices', {
    /** 设备标识（前端生成的 uuid） */
    id: text('id').primaryKey(),
    /** 设备名（默认按 UA 推断，用户可重命名） */
    name: text('name').notNull(),
    /** User-Agent（识别系统 / 浏览器） */
    ua: text('ua').notNull().default(''),
    /** 最后访问 IP */
    last_ip: text('last_ip').notNull().default(''),
    /** 是否拉黑（拉黑后该设备的一切请求拒绝） */
    blocked: integer('blocked').notNull().default(0),
    /** 首次访问时间 */
    first_seen: text('first_seen')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`),
    /** 最后访问时间 */
    last_seen: text('last_seen')
        .notNull()
        .default(sql`(datetime('now', 'localtime'))`)
})

/**
 * 传输消息：文字消息与剪贴板条目共用一条时间线。
 * 两者都是「一条带方向的文本 + 时间」，合表后分页 / 清理 / 搜索只写一遍。
 */
export const transferMessages = sqliteTable(
    'transfer_messages',
    {
        /** 自增主键（同秒多条时按 id 定序） */
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 类型：text 文字消息 / clipboard 剪贴板 */
        kind: text('kind').notNull().default('text'),
        /** 方向：pc2mobile 电脑→手机 / mobile2pc 手机→电脑 */
        direction: text('direction').notNull(),
        /** 来源设备标识（电脑发出为 null） */
        device_id: text('device_id'),
        /** 来源设备名（冗余存储，设备删除后仍可读） */
        device_name: text('device_name').notNull().default(''),
        /** 文本内容 */
        content: text('content').notNull(),
        /** 是否置顶（置顶消息不被一键清空） */
        pinned: integer('pinned').notNull().default(0),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_transfer_messages_kind').on(table.kind, table.id)]
)

/**
 * 传输文件：手机上传的收件与电脑待发的发件箱共用一张表，
 * direction 区分方向；磁盘是事实源，本表只存元数据（谁传的 / 是否已下载）。
 */
export const transferFiles = sqliteTable(
    'transfer_files',
    {
        /** 自增主键 */
        id: integer('id').primaryKey({ autoIncrement: true }),
        /** 方向：mobile2pc 手机上传 / pc2mobile 电脑发往手机 */
        direction: text('direction').notNull(),
        /** 来源设备标识（电脑发出为 null） */
        device_id: text('device_id'),
        /** 来源设备名（冗余存储） */
        device_name: text('device_name').notNull().default(''),
        /** 展示文件名（已清洗，不含路径） */
        file_name: text('file_name').notNull(),
        /** 磁盘绝对路径 */
        abs_path: text('abs_path').notNull(),
        /** 文件大小（字节） */
        size: integer('size').notNull().default(0),
        /** 状态：ready 就绪 / done 已完成 / failed 文件已丢失 */
        status: text('status').notNull().default('ready'),
        /** 电脑→手机：被下载的时间（未被下载为 null） */
        downloaded_at: text('downloaded_at'),
        created_at: text('created_at')
            .notNull()
            .default(sql`(datetime('now', 'localtime'))`)
    },
    (table) => [index('idx_transfer_files_direction').on(table.direction, table.status)]
)
