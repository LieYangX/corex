/**
 * 任务业务服务（工作台）
 *
 * 任务 = 流程的人工执行实例：创建时关联流程最新已发布版本快照，
 * 由人工通过「推进 / 回退」驱动游标逐节点前进（可填非必填备注），
 * 推进进入节点时触发该节点在流程定义中绑定的插件，并遵循 on_error 策略。
 */

import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmdirSync,
    rmSync,
    statSync,
    writeFileSync
} from 'fs'
import { basename, join, relative, resolve, sep } from 'path'
import { and, asc, desc, eq, isNotNull, like, max, or, sql } from 'drizzle-orm'
import { TASK_WORKDIR_MARKER } from '@shared/constants'
import { logger } from '../utils/logger'
import { db } from '../database/drizzle'
import {
    flowVersions,
    flows,
    plugins,
    taskEvents,
    taskLogs,
    tasks
} from '../database/drizzle/schema'
import { parseSnapshot, type SnapshotNode } from '../flow/snapshot'
import { enterTaskNode, leaveTaskNode } from '../flow/task-engine'
import { getFileRoot } from './settings.service'
import { getLatestVersion } from './flow.service'
import type {
    CreateTaskDTO,
    HomeStats,
    MoveTaskDTO,
    Task,
    TaskDetail,
    TaskEvent,
    TaskLog,
    TaskNodeState,
    TaskNodeStatus,
    TaskStatus,
    TaskWorkdirInfo,
    UpdateTaskDTO
} from '@shared/types'

/** 任务行类型 */
type TaskRow = (typeof tasks)['$inferSelect']

/** 任务列表入参 */
export interface TaskListParams {
    status?: TaskStatus
    keyword?: string
    /** 关联流程模板 ID（按流程过滤） */
    flowId?: number
}

/**
 * 创建任务：关联流程最新已发布版本快照，游标置于启动节点，状态待处理。
 * 创建即进入启动节点，触发 start 节点绑定的插件（与测试运行一致）。
 *
 * 工作目录统一规则：未显式指定时默认「清洗后的任务标题」（文件管理根目录 + 任务名称），
 * 显式指定则以其为准：清洗后按相对文件管理根目录自动创建（清洗无效阻断创建）。
 *
 * @param data 创建参数
 * @returns 新建的任务
 */
export async function createTask(data: CreateTaskDTO): Promise<Task> {
    const version = getLatestVersion(data.flow_id)
    if (!version) {
        throw new Error('流程尚未发布，无法创建任务')
    }
    const snapshot = parseSnapshot(version.definition_json)
    if (snapshot.nodes.length < 2) {
        throw new Error('流程节点结构异常，无法创建任务')
    }
    const flowName = requireFlowName(data.flow_id)
    // 父任务存在性校验（作为子任务创建时）
    if (data.parent_task_id !== undefined) {
        if (!db.select().from(tasks).where(eq(tasks.id, data.parent_task_id)).get()) {
            throw new Error('父任务不存在')
        }
    }
    // 工作目录：未显式指定时默认「清洗后的任务标题」（统一规则），
    // 显式指定时清洗并校验；目录在文件管理根目录下自动创建
    let workdir: string | null = null
    if (data.workdir !== undefined && data.workdir.trim()) {
        workdir = sanitizeWorkdir(data.workdir)
        if (!workdir) {
            throw new Error('工作目录无效：仅包含非法字符')
        }
    } else {
        // 标题清洗后为空（全非法字符）时保留无目录语义，不阻断任务创建
        workdir = sanitizeWorkdir(data.title) || null
    }
    if (workdir) {
        createWorkdirOnDisk(workdir)
    }
    const row = db
        .insert(tasks)
        .values({
            title: data.title,
            description: data.description ?? '',
            flow_id: data.flow_id,
            flow_version_id: version.id,
            status: 'pending',
            current_node_index: 0,
            parent_task_id: data.parent_task_id ?? null,
            workdir,
            context: '{}'
        })
        .returning()
        .get() as TaskRow

    // 工作目录内写入任务标记（唯一事实源，随目录移动 / 改名保留）；
    // 写入失败不阻断任务创建，校正环节会回填自愈
    if (workdir) {
        writeWorkdirMarker(workdir, row.id)
    }

    // 任务创建即进入启动节点：触发启动节点「开始事件」绑定的插件，并持久化数据袋
    const startNode = snapshot.nodes[0]
    const fire = await enterTaskNode(
        startNode,
        {},
        {
            taskId: row.id,
            flowId: data.flow_id,
            flowName,
            versionNo: version.version_no,
            // 把任务信息注入流程入参，插件参数可用 {{input.title}} 等模板替换
            input: {
                taskId: row.id,
                title: row.title,
                description: row.description,
                flowName,
                flowId: data.flow_id
            },
            writeLog: (log) => insertLog(row.id, startNode, log)
        }
    )
    if (fire.aborted) {
        // 启动节点插件失败（abort 策略）时回滚任务创建，并清理本次新建的空工作目录
        db.delete(tasks).where(eq(tasks.id, row.id)).run()
        if (workdir) {
            removeEmptyWorkdirOnDisk(workdir)
        }
        throw new Error('启动节点插件执行失败，任务创建被阻断')
    }
    db.update(tasks)
        .set({ context: JSON.stringify(fire.context) })
        .where(eq(tasks.id, row.id))
        .run()

    return toTask(
        row,
        flowName,
        version.version_no,
        parentTitleOf(row.parent_task_id),
        currentNodeNameOf(row.flow_version_id, row.current_node_index)
    )
}

/**
 * 更新任务信息
 *
 * @param id 任务 ID
 * @param data 更新参数（字段可选）
 * @returns 更新后的任务
 */
export function updateTask(id: number, data: UpdateTaskDTO): Task {
    const row = getTaskOrThrow(id)
    const patch: Record<string, unknown> = { updated_at: sql`(datetime('now','localtime'))` }
    if (data.title !== undefined) patch.title = data.title
    if (data.description !== undefined) patch.description = data.description
    const updated = db.update(tasks).set(patch).where(eq(tasks.id, id)).returning().get() as TaskRow
    return toTask(
        updated,
        requireFlowName(row.flow_id),
        versionNoOf(row.flow_version_id),
        parentTitleOf(row.parent_task_id),
        currentNodeNameOf(row.flow_version_id, row.current_node_index)
    )
}

/**
 * 列出全部任务的工作目录映射（文件管理标记任务归属用）
 *
 * 直读 tasks.workdir 一等字段（创建任务时确定）：任务有工作目录才返回，
 * 标记固定打在任务目录本身（不随目录下内容收窄）。
 * workdir 为相对文件管理根目录的路径。
 *
 * @returns 任务工作目录信息列表
 */
export function listTaskWorkdirs(): TaskWorkdirInfo[] {
    const rows = db
        .select({ id: tasks.id, title: tasks.title, status: tasks.status, workdir: tasks.workdir })
        .from(tasks)
        .all()
    const result: TaskWorkdirInfo[] = []
    for (const row of rows) {
        if (!row.workdir) continue
        result.push({
            workdir: row.workdir,
            task_id: row.id,
            task_title: row.title,
            status: row.status as TaskStatus
        })
    }
    return result
}

/** 工作目录标记扫描的最大递归深度（防御异常深目录） */
const WORKDIR_RECONCILE_MAX_DEPTH = 32

/**
 * 解析任务标记文件内容为任务 ID
 *
 * 标记文件内容为纯数字 task_id；读取失败 / 内容非法返回 null（忽略该标记）。
 *
 * @param markerPath 标记文件绝对路径
 * @returns 任务 ID（非法时 null）
 */
function parseMarkerTaskId(markerPath: string): number | null {
    try {
        const raw = readFileSync(markerPath, 'utf8').trim()
        const id = Number(raw)
        return Number.isInteger(id) && id > 0 ? id : null
    } catch {
        return null
    }
}

/**
 * 在任务工作目录内写入任务标记文件（内容 = task_id）
 *
 * 标记文件是任务工作目录的唯一事实源（随目录移动 / 改名保留）；
 * 内容与已存在标记一致时不重写，避免产生版本库噪音。
 * 写入失败不阻断任务流程（校正会回填自愈）。
 *
 * @param rel 相对文件管理根目录的工作目录路径
 * @param taskId 任务 ID
 */
function writeWorkdirMarker(rel: string, taskId: number): void {
    const abs = workdirAbs(rel)
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
        return
    }
    const markerPath = join(abs, TASK_WORKDIR_MARKER)
    const content = String(taskId)
    try {
        if (existsSync(markerPath) && readFileSync(markerPath, 'utf8').trim() === content) {
            return
        }
        writeFileSync(markerPath, content, 'utf8')
    } catch (error) {
        logger.error(`任务工作目录标记写入失败：${rel}（${messageOf(error)}）`)
    }
}

/**
 * 扫描文件管理根目录内的全部任务标记文件，建立 task_id → 目录相对路径映射
 *
 * 同一 task_id 出现多个标记（复制目录等）时视为歧义：移出映射，由校正环节跳过不猜。
 *
 * @param root 文件管理根目录绝对路径
 * @returns 标记映射与歧义 task_id 集合
 */
function scanWorkdirMarkers(root: string): { byTask: Map<number, string>; ambiguous: Set<number> } {
    const byTask = new Map<number, string>()
    const ambiguous = new Set<number>()

    /**
     * 递归扫描
     *
     * @param dir 当前目录
     * @param depth 当前深度
     */
    const walk = (dir: string, depth: number): void => {
        if (depth > WORKDIR_RECONCILE_MAX_DEPTH) {
            return
        }
        let entries
        try {
            entries = readdirSync(dir, { withFileTypes: true })
        } catch {
            // 目录不可读（已删除 / 权限不足）：跳过
            return
        }
        for (const entry of entries) {
            const child = join(dir, entry.name)
            if (entry.isDirectory()) {
                walk(child, depth + 1)
            } else if (entry.name === TASK_WORKDIR_MARKER) {
                const taskId = parseMarkerTaskId(child)
                if (taskId === null) {
                    continue
                }
                if (ambiguous.has(taskId)) {
                    continue
                }
                if (byTask.has(taskId)) {
                    byTask.delete(taskId)
                    ambiguous.add(taskId)
                } else {
                    byTask.set(taskId, relative(root, dir).replace(/\\/g, '/'))
                }
            }
        }
    }
    walk(root, 0)
    return { byTask, ambiguous }
}

/**
 * 在指定目录内按目录名递归查找全部同名目录
 *
 * @param dir 起始目录绝对路径
 * @param name 目标目录名
 * @param depth 当前递归深度
 * @returns 命中目录绝对路径列表（未命中返回空数组）
 */
function findDirsByName(dir: string, name: string, depth = 0): string[] {
    if (depth > WORKDIR_RECONCILE_MAX_DEPTH) {
        return []
    }
    const hits: string[] = []
    let entries
    try {
        entries = readdirSync(dir, { withFileTypes: true })
    } catch {
        // 目录不可读（已删除 / 权限不足）：返回已收集的命中
        return hits
    }
    for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const child = join(dir, entry.name)
        if (entry.name === name) {
            hits.push(child)
        }
        if (depth < WORKDIR_RECONCILE_MAX_DEPTH) {
            hits.push(...findDirsByName(child, name, depth + 1))
        }
    }
    return hits
}

/**
 * 存量迁移：按名称唯一匹配找回丢失的工作目录
 *
 * 仅在「无标记且 DB 路径缺失」时触发（标记功能上线前被外部搬动 / 改名的历史任务）：
 * 依次按 workdir 的 basename、清洗后的任务标题搜索同名目录（workdir 默认即清洗后的标题，
 * 改名成标题是常见情形）；已带任务标记的目录视为已被认领，不参与匹配；唯一命中才采用。
 *
 * @param root 文件管理根目录绝对路径
 * @param row 任务行（含标题，workdir 为空时跳过）
 * @returns 唯一匹配的目录相对路径（无匹配 / 歧义时 null）
 */
function findLegacyWorkdir(
    root: string,
    row: { workdir: string | null; title: string }
): string | null {
    const workdirName = row.workdir ? basename(row.workdir) : ''
    const names = [...new Set([workdirName, sanitizeWorkdir(row.title)])].filter(Boolean)
    const candidates: string[] = []
    for (const name of names) {
        const hits = findDirsByName(root, name).filter(
            (h) => !existsSync(join(h, TASK_WORKDIR_MARKER))
        )
        if (hits.length === 1) {
            candidates.push(relative(root, hits[0]).replace(/\\/g, '/'))
        }
    }
    return candidates.length === 1 ? candidates[0] : null
}

/**
 * 校正任务工作目录（归一化唯一更新链路，文件监听变化 / 应用启动时调用）
 *
 * 任务标记文件（.corex-task）是唯一事实源，tasks.workdir 仅为派生缓存：
 * - 标记命中且任务存在：更新 tasks.workdir 到标记位置（唯一更新点），外部任意搬动 / 改名均可跟随；
 * - 目录仍在但缺标记（老数据 / 标记写失败）：回填标记自愈；
 * - 目录与标记均缺失（外部删除）：保持缓存旧值；
 * - 同一 task_id 多个标记（歧义）：不更新不猜；
 * - legacySearch（仅启动校正）：为标记功能前被搬动 / 改名的历史任务按名称唯一匹配找回。
 *
 * @param opts 校正选项（legacySearch：是否执行存量名称匹配迁移，默认关闭）
 * @returns 本次校正更新的任务数
 */
export function reconcileWorkdirs(opts?: { legacySearch?: boolean }): number {
    const doLegacy = opts?.legacySearch === true
    const root = resolve(workdirRoot())
    const { byTask, ambiguous } = scanWorkdirMarkers(root)
    const rows = db
        .select({ id: tasks.id, title: tasks.title, workdir: tasks.workdir })
        .from(tasks)
        .all()
    let count = 0
    for (const row of rows) {
        if (!row.workdir) {
            continue
        }
        if (ambiguous.has(row.id)) {
            // 歧义：多个目录声称同一任务，不猜
            continue
        }
        const markedRel = byTask.get(row.id)
        if (markedRel !== undefined && markedRel !== row.workdir) {
            db.update(tasks)
                .set({ workdir: markedRel, updated_at: sql`(datetime('now','localtime'))` })
                .where(eq(tasks.id, row.id))
                .run()
            count++
            continue
        }
        if (markedRel === undefined) {
            const abs = resolve(root, row.workdir)
            if (existsSync(abs)) {
                // 目录仍在但缺标记：回填自愈（老数据 / 标记写失败 / 手动删标记后目录还在）
                writeWorkdirMarker(row.workdir, row.id)
            } else if (doLegacy) {
                // 存量迁移：目录不在 DB 路径上（标记功能前被外部搬动 / 改名），按名称唯一匹配找回
                const found = findLegacyWorkdir(root, row)
                if (found) {
                    writeWorkdirMarker(found, row.id)
                    db.update(tasks)
                        .set({ workdir: found, updated_at: sql`(datetime('now','localtime'))` })
                        .where(eq(tasks.id, row.id))
                        .run()
                    count++
                }
            }
        }
    }
    return count
}

/**
 * 删除任务（轨迹与日志随任务级联删除；存在子任务时禁止删除）
 *
 * 勾选 removeWorkdir 时先删除任务工作目录（含全部内容）再删任务记录，
 * 目录删除失败则中止删除，避免留下无法归属的目录。
 *
 * @param id 任务 ID
 * @param opts 删除选项（removeWorkdir：是否一并删除任务工作目录）
 * @returns 是否删除成功
 */
export function deleteTask(id: number, opts: { removeWorkdir?: boolean } = {}): boolean {
    const row = getTaskOrThrow(id)
    const children = db
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.parent_task_id, id))
        .all()
    if (children.length > 0) {
        throw new Error(`该任务下有 ${children.length} 个子任务，请先删除子任务`)
    }
    // 先清理工作目录再删任务记录，保证失败时任务仍可操作
    if (opts.removeWorkdir && row.workdir) {
        removeWorkdirOnDisk(row.workdir)
    }
    db.delete(tasks).where(eq(tasks.id, id)).run()
    return true
}

/**
 * 取消任务
 *
 * @param id 任务 ID
 * @param opts 取消选项（removeWorkdir：是否一并删除任务工作目录）
 * @returns 更新后的任务
 */
export function cancelTask(id: number, opts: { removeWorkdir?: boolean } = {}): Task {
    const row = getTaskOrThrow(id)
    if (row.status === 'completed' || row.status === 'cancelled') {
        throw new Error('已完成 / 已取消的任务无需再取消')
    }
    if (opts.removeWorkdir && row.workdir) {
        removeWorkdirOnDisk(row.workdir)
    }
    const updated = db
        .update(tasks)
        .set({ status: 'cancelled', updated_at: sql`(datetime('now','localtime'))` })
        .where(eq(tasks.id, id))
        .returning()
        .get() as TaskRow
    return toTask(
        updated,
        requireFlowName(row.flow_id),
        versionNoOf(row.flow_version_id),
        parentTitleOf(row.parent_task_id),
        currentNodeNameOf(row.flow_version_id, row.current_node_index)
    )
}

/**
 * 查询任务列表（可按状态 / 关键字过滤）
 *
 * 排序规则：先按状态（待处理 → 进行中 → 已完成 → 已取消），
 * 同一状态内按创建时间倒序。
 *
 * @param params 过滤条件
 * @returns 任务列表
 */
export function listTasks(params: TaskListParams = {}): Task[] {
    const conds: ReturnType<typeof eq>[] = []
    if (params.status) {
        conds.push(eq(tasks.status, params.status))
    }
    if (params.flowId) {
        conds.push(eq(tasks.flow_id, params.flowId))
    }
    const keyword = params.keyword?.trim()
    if (keyword) {
        // 关键字同时匹配标题 / 描述 / 工作目录，目录也可按段名筛选
        const combined = or(
            like(tasks.title, `%${keyword}%`),
            like(tasks.description, `%${keyword}%`),
            like(tasks.workdir, `%${keyword}%`)
        )
        if (combined) {
            conds.push(combined)
        }
    }
    const rows = db
        .select({
            task: tasks,
            flowName: flows.name,
            versionNo: flowVersions.version_no
        })
        .from(tasks)
        .innerJoin(flows, eq(tasks.flow_id, flows.id))
        .innerJoin(flowVersions, eq(tasks.flow_version_id, flowVersions.id))
        .where(conds.length ? and(...conds) : undefined)
        // 状态优先排序（待处理 → 进行中 → 已完成 → 已取消），同状态内创建时间倒序
        .orderBy(
            asc(
                sql`CASE ${tasks.status} WHEN 'pending' THEN 0 WHEN 'running' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END`
            ),
            desc(tasks.created_at)
        )
        .all()
    return rows.map((row) =>
        toTask(
            row.task,
            row.flowName,
            row.versionNo,
            parentTitleOf(row.task.parent_task_id),
            currentNodeNameOf(row.task.flow_version_id, row.task.current_node_index)
        )
    )
}

/**
 * 查询任务详情（任务 + 快照节点 + 轨迹 + 插件日志 + 父子任务）
 *
 * @param id 任务 ID
 * @returns 任务详情
 */
export function getTaskDetail(id: number): TaskDetail {
    const { row, flowName, versionNo } = getTaskJoined(id)
    const version = getVersionOrThrow(row.flow_version_id)
    const snapshot = parseSnapshot(version.definition_json)
    const events = db
        .select()
        .from(taskEvents)
        .where(eq(taskEvents.task_id, id))
        .orderBy(asc(taskEvents.id))
        .all()
        .map((entry) => toEvent(entry))
    const logs = db
        .select()
        .from(taskLogs)
        .where(eq(taskLogs.task_id, id))
        .orderBy(asc(taskLogs.id))
        .all()
        .map((entry) => toLog(entry))
    // 父任务（存在时非空）
    let parentTask: Task | null = null
    if (row.parent_task_id) {
        const parentRow = db.select().from(tasks).where(eq(tasks.id, row.parent_task_id)).get()
        if (parentRow) {
            parentTask = toTask(
                parentRow,
                requireFlowName(parentRow.flow_id),
                versionNoOf(parentRow.flow_version_id),
                '',
                currentNodeNameOf(parentRow.flow_version_id, parentRow.current_node_index)
            )
        }
    }
    // 子任务列表（按创建时间倒序）
    const subtasks = db
        .select({ task: tasks, flowName: flows.name, versionNo: flowVersions.version_no })
        .from(tasks)
        .innerJoin(flows, eq(tasks.flow_id, flows.id))
        .innerJoin(flowVersions, eq(tasks.flow_version_id, flowVersions.id))
        .where(eq(tasks.parent_task_id, id))
        .orderBy(desc(tasks.created_at))
        .all()
        .map((entry) =>
            toTask(
                entry.task,
                entry.flowName,
                entry.versionNo,
                row.title,
                currentNodeNameOf(entry.task.flow_version_id, entry.task.current_node_index)
            )
        )
    return {
        task: toTask(
            row,
            flowName,
            versionNo,
            parentTitleOf(row.parent_task_id),
            currentNodeNameOf(row.flow_version_id, row.current_node_index)
        ),
        nodes: snapshot.nodes.map((node, index) => toNodeState(node, index, row)),
        events,
        logs,
        parent_task: parentTask,
        subtasks,
        // 透出任务上下文（含插件参数），供前端查看节点参数与运行数据
        context: parseContext(row.context)
    }
}

/**
 * 推进 / 回退任务
 *
 * 推进：游标 +1，触发落地节点的插件，遵循 on_error 策略；
 * 回退：游标 -1（不低于启动节点），不触发插件；
 * 两者都记录一条轨迹，备注非必填。
 *
 * @param id 任务 ID
 * @param data 移动参数
 * @returns 更新后的任务详情
 */
export async function moveTask(id: number, data: MoveTaskDTO): Promise<TaskDetail> {
    const { row, flowName, versionNo } = getTaskJoined(id)
    if (row.status === 'cancelled') {
        throw new Error('任务已取消，无法操作')
    }
    const version = getVersionOrThrow(row.flow_version_id)
    const snapshot = parseSnapshot(version.definition_json)
    const nodes = snapshot.nodes
    const remark = data.remark?.trim() ?? ''
    const fromIndex = row.current_node_index

    if (data.action === 'retreat') {
        if (fromIndex <= 0) {
            throw new Error('已在启动节点，无法回退')
        }
        const toIndex = fromIndex - 1
        const nextStatus = statusForIndex(toIndex, nodes.length)
        db.update(tasks)
            .set({
                current_node_index: toIndex,
                status: nextStatus,
                completed_at: null,
                updated_at: sql`(datetime('now','localtime'))`
            })
            .where(eq(tasks.id, id))
            .run()
        insertEvent(
            id,
            'retreat',
            fromIndex,
            toIndex,
            nodes[fromIndex].name,
            nodes[toIndex].name,
            remark
        )
        return getTaskDetail(id)
    }

    // advance：先离开当前节点（触发其「结束事件」），再进入下一节点（触发其「开始事件」）
    if (fromIndex >= nodes.length - 1) {
        throw new Error('已到达结束节点，任务已完成')
    }
    const toIndex = fromIndex + 1
    const target = nodes[toIndex]
    const source = nodes[fromIndex]
    const fireCtx = {
        taskId: id,
        flowId: row.flow_id,
        flowName,
        versionNo,
        // 把任务信息注入流程入参，插件参数可用 {{input.title}} / {{input.description}} 等模板替换
        input: {
            taskId: id,
            title: row.title,
            description: row.description,
            flowName,
            flowId: row.flow_id
        }
    }
    // 1) 离开当前节点 → 触发其「结束事件」绑定插件
    let fire = await leaveTaskNode(source, parseContext(row.context), {
        ...fireCtx,
        writeLog: (log) => insertLog(id, source, log)
    })
    if (fire.aborted) {
        throw new Error(`推进被阻断：${source.name} 节点结束事件插件执行失败`)
    }
    // 2) 进入下一节点 → 触发其「开始事件」绑定插件（基于离开后的数据袋继续累积）
    fire = await enterTaskNode(target, fire.context, {
        ...fireCtx,
        writeLog: (log) => insertLog(id, target, log)
    })
    if (fire.aborted) {
        throw new Error(`推进被阻断：${target.name} 节点插件执行失败`)
    }
    // 推进到结束节点后补触发其「结束事件」：任务到达结束节点即完成，
    // 之后的"离开"动作不再发生，若不在此触发则结束节点结束事件永不执行
    if (toIndex === nodes.length - 1) {
        fire = await leaveTaskNode(target, fire.context, {
            ...fireCtx,
            writeLog: (log) => insertLog(id, target, log)
        })
        if (fire.aborted) {
            throw new Error(`推进被阻断：${target.name} 节点结束事件插件执行失败`)
        }
    }
    const nextStatus = statusForIndex(toIndex, nodes.length)
    db.update(tasks)
        .set({
            current_node_index: toIndex,
            status: nextStatus,
            context: JSON.stringify(fire.context),
            completed_at: nextStatus === 'completed' ? sql`(datetime('now','localtime'))` : null,
            updated_at: sql`(datetime('now','localtime'))`
        })
        .where(eq(tasks.id, id))
        .run()
    insertEvent(id, 'advance', fromIndex, toIndex, nodes[fromIndex].name, target.name, remark)
    return getTaskDetail(id)
}

/**
 * 升级任务到流程最新已发布版本（相当于用新流程重新执行）
 *
 * 任务切换最新版本快照：游标重置到启动节点（状态 pending）、运行上下文清空
 * （旧版本插件参数与新节点结构不匹配，视为新流程），轨迹与日志历史保留，
 * 并写入一条升级留痕日志。已完成 / 已取消的任务不可升级。
 *
 * @param id 任务 ID
 * @returns 更新后的任务详情
 */
export function upgradeTaskVersion(id: number): TaskDetail {
    const { row } = getTaskJoined(id)
    if (row.status === 'completed' || row.status === 'cancelled') {
        throw new Error('已完成 / 已取消的任务无法升级流程版本')
    }
    const latest = getLatestVersion(row.flow_id)
    if (!latest) {
        throw new Error('流程尚未发布，无法升级')
    }
    if (latest.id === row.flow_version_id) {
        throw new Error('任务已在最新版本，无需升级')
    }
    const oldVersionNo = versionNoOf(row.flow_version_id)
    db.update(tasks)
        .set({
            flow_version_id: latest.id,
            current_node_index: 0,
            status: 'pending',
            completed_at: null,
            context: '{}',
            updated_at: sql`(datetime('now','localtime'))`
        })
        .where(eq(tasks.id, id))
        .run()
    // 升级留痕：写入一条系统日志，说明新旧版本切换
    db.insert(taskLogs)
        .values({
            task_id: id,
            node_key: '',
            node_name: '系统',
            event_type: 'upgrade',
            plugin_key: 'engine',
            level: 'info',
            message: `流程版本已升级 v${oldVersionNo} → v${latest.version_no}，任务按新版本执行`
        })
        .run()
    return getTaskDetail(id)
}

/**
 * 首页统计
 *
 * @returns 统计与最近任务
 */
export function getHomeStats(): HomeStats {
    const statusCounts = db
        .select({ status: tasks.status, count: sql<number>`count(*)` })
        .from(tasks)
        .groupBy(tasks.status)
        .all()
    const countOf = (status: TaskStatus): number =>
        statusCounts.find((item) => item.status === status)?.count ?? 0
    const flowTotal = db.select({ id: flows.id }).from(flows).all().length
    const pluginTotal = db.select({ id: plugins.id }).from(plugins).all().length
    // 子任务总数（挂在主任务下的任务数）
    const subtaskTotal =
        db
            .select({ count: sql<number>`count(*)` })
            .from(tasks)
            .where(isNotNull(tasks.parent_task_id))
            .all()[0]?.count ?? 0
    // 每个任务的最新轨迹事件时间（无轨迹的任务回退更新时间）
    const latestEvents = db
        .select({ taskId: taskEvents.task_id, latest: max(taskEvents.created_at) })
        .from(taskEvents)
        .groupBy(taskEvents.task_id)
        .all()
    const eventTime = new Map(latestEvents.map((entry) => [entry.taskId, entry.latest as string]))
    const recentRows = db
        .select({
            task: tasks,
            flowName: flows.name,
            versionNo: flowVersions.version_no,
            updatedAt: tasks.updated_at
        })
        .from(tasks)
        .innerJoin(flows, eq(tasks.flow_id, flows.id))
        .innerJoin(flowVersions, eq(tasks.flow_version_id, flowVersions.id))
        .all()
    // 按轨迹最新事件时间倒序排序（无事件回退更新时间），
    // 首页三个页签（最近任务/已完成/待处理）各自取最近 N 条
    const rankOf = (row: (typeof recentRows)[number]): string =>
        eventTime.get(row.task.id) ?? row.updatedAt
    recentRows.sort((a, b) => (rankOf(b) > rankOf(a) ? 1 : rankOf(b) < rankOf(a) ? -1 : 0))
    const RECENT_LIMIT = 8
    const toRecentTask = (row: (typeof recentRows)[number]): Task =>
        toTask(
            row.task,
            row.flowName,
            row.versionNo,
            parentTitleOf(row.task.parent_task_id),
            currentNodeNameOf(row.task.flow_version_id, row.task.current_node_index)
        )
    return {
        task_total:
            countOf('pending') + countOf('running') + countOf('completed') + countOf('cancelled'),
        task_pending: countOf('pending'),
        task_running: countOf('running'),
        task_completed: countOf('completed'),
        task_cancelled: countOf('cancelled'),
        subtask_total: subtaskTotal,
        flow_total: flowTotal,
        plugin_total: pluginTotal,
        recent_tasks: recentRows
            .filter((row) => row.task.status === 'pending' || row.task.status === 'running')
            .slice(0, RECENT_LIMIT)
            .map(toRecentTask),
        recent_completed: recentRows
            .filter((row) => row.task.status === 'completed')
            .slice(0, RECENT_LIMIT)
            .map(toRecentTask),
        recent_pending: recentRows
            .filter((row) => row.task.status === 'pending')
            .slice(0, RECENT_LIMIT)
            .map(toRecentTask)
    }
}

// ============================================================
// 内部辅助
// ============================================================

/**
 * 查询任务并联查流程名 / 版本号，不存在时抛错
 *
 * @param id 任务 ID
 * @returns 任务行 + 流程名 + 版本号
 */
function getTaskJoined(id: number): { row: TaskRow; flowName: string; versionNo: number } {
    const joined = db
        .select({ task: tasks, flowName: flows.name, versionNo: flowVersions.version_no })
        .from(tasks)
        .innerJoin(flows, eq(tasks.flow_id, flows.id))
        .innerJoin(flowVersions, eq(tasks.flow_version_id, flowVersions.id))
        .where(eq(tasks.id, id))
        .get()
    if (!joined) {
        throw new Error('任务不存在')
    }
    return { row: joined.task, flowName: joined.flowName, versionNo: joined.versionNo }
}

/**
 * 查询任务，不存在时抛错
 *
 * @param id 任务 ID
 * @returns 任务行
 */
function getTaskOrThrow(id: number): TaskRow {
    const row = db.select().from(tasks).where(eq(tasks.id, id)).get()
    if (!row) {
        throw new Error('任务不存在')
    }
    return row
}

/**
 * 查询流程名
 *
 * @param flowId 流程 ID
 * @returns 流程名
 */
function requireFlowName(flowId: number): string {
    const flow = db.select().from(flows).where(eq(flows.id, flowId)).get()
    if (!flow) {
        throw new Error('流程不存在')
    }
    return flow.name
}

/**
 * 查询版本号
 *
 * @param versionId 版本 ID
 * @returns 版本号
 */
function versionNoOf(versionId: number): number {
    return getVersionOrThrow(versionId).version_no
}

/**
 * 查询版本记录，不存在时抛错
 *
 * @param id 版本 ID
 * @returns 版本记录
 */
function getVersionOrThrow(id: number): (typeof flowVersions)['$inferSelect'] {
    const version = db.select().from(flowVersions).where(eq(flowVersions.id, id)).get()
    if (!version) {
        throw new Error('版本不存在')
    }
    return version
}

/**
 * 由游标下标推导任务状态
 *
 * @param index 游标下标
 * @param nodeCount 快照节点总数
 * @returns 任务状态
 */
function statusForIndex(index: number, nodeCount: number): TaskStatus {
    if (index >= nodeCount - 1) return 'completed'
    if (index <= 0) return 'pending'
    return 'running'
}

/**
 * 解析快照节点详情（含相对任务游标的展示状态）
 *
 * @param node 快照节点
 * @param index 节点下标
 * @param task 任务行
 * @returns 节点详情
 */
function toNodeState(node: SnapshotNode, index: number, task: TaskRow): TaskNodeState {
    let status: TaskNodeStatus
    if (task.status === 'completed') {
        status = 'done'
    } else if (index < task.current_node_index) {
        status = 'done'
    } else if (index === task.current_node_index) {
        status = 'current'
    } else {
        status = 'upcoming'
    }
    return {
        index,
        node_key: node.key,
        node_name: node.name,
        node_type: node.type,
        state: status
    }
}

/**
 * 解析任务 DB 行中的 context JSON
 *
 * @param context JSON 字符串
 * @returns 数据袋对象
 */
function parseContext(context: string): Record<string, unknown> {
    try {
        const parsed = JSON.parse(context)
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {}
    } catch {
        return {}
    }
}

/**
 * 任务工作目录根（文件管理根目录；纯 Node 测试环境回退当前目录）
 *
 * @returns 工作目录根绝对路径
 */
function workdirRoot(): string {
    try {
        return getFileRoot()
    } catch {
        return process.cwd()
    }
}

/**
 * 解析工作目录为根目录内绝对路径（越界路径直接拒绝）
 *
 * @param rel 相对文件管理根目录的路径
 * @returns 根目录内绝对路径
 */
function workdirAbs(rel: string): string {
    const root = workdirRoot()
    const abs = resolve(root, rel)
    if (abs !== root && !abs.startsWith(root + sep)) {
        throw new Error(`工作目录越界：${rel}`)
    }
    return abs
}

/**
 * 清洗工作目录路径（Windows 非法字符替换、去尾随点/空格、设备保留名加前缀）
 *
 * 支持 / 与 \ 两种分隔符（统一为 /），按段清洗，空段剔除；
 * `..` 等越界尝试由 workdirAbs 的根目录边界检查拦截。
 *
 * @param raw 原始输入
 * @returns 清洗后的相对路径（清洗后为空时返回空串）
 */
export function sanitizeWorkdir(raw: string): string {
    const segments = raw
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .map((segment) => {
            // Windows 非法文件名字符统一替换为 -
            let name = segment.replace(/[<>:"|?*]/g, '-')
            // 去尾随点、空格与替换产生的 -（Windows 命名限制）
            name = name.replace(/[-\s.]+$/g, '')
            // 设备保留名（CON / PRN / AUX / NUL / COM1-9 / LPT1-9）加前缀防冲突
            if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) {
                name = `_${name}`
            }
            return name
        })
        .filter(Boolean)
    return segments.join('/')
}

/**
 * 在文件管理根目录下创建工作目录（多级路径自动创建，目录已存在时复用）
 *
 * @param rel 相对路径
 */
function createWorkdirOnDisk(rel: string): void {
    try {
        mkdirSync(workdirAbs(rel), { recursive: true })
    } catch (error) {
        throw new Error(`创建工作目录失败：${rel}（${messageOf(error)}）`)
    }
}

/**
 * 删除任务工作目录（含全部内容，仅限文件管理根目录内且非根目录本身）
 *
 * @param rel 相对路径
 */
function removeWorkdirOnDisk(rel: string): void {
    const abs = workdirAbs(rel)
    if (abs === workdirRoot()) {
        throw new Error('拒绝删除任务工作目录：不允许指向文件管理根目录')
    }
    if (!existsSync(abs)) {
        return
    }
    try {
        rmSync(abs, { recursive: true, force: true })
    } catch (error) {
        throw new Error(`删除任务工作目录失败：${rel}（${messageOf(error)}）`)
    }
}

/**
 * 删除本次任务创建产生的空工作目录（非空目录保留：可能已有内容写入）
 *
 * @param rel 相对路径
 */
function removeEmptyWorkdirOnDisk(rel: string): void {
    try {
        const abs = workdirAbs(rel)
        // 标记文件是内部文件：先移除，目录仅含标记时仍视为空目录清理（任务已回滚，不阻断）
        const marker = join(abs, TASK_WORKDIR_MARKER)
        if (existsSync(marker)) {
            rmSync(marker, { force: true })
        }
        // rmdirSync 只能删除空目录，非空 / 不存在时抛错并静默放弃（任务已回滚，不阻断）
        rmdirSync(abs)
    } catch {
        // 忽略：目录非空 / 不存在 / 权限问题均不影响回滚结果
    }
}

/**
 * 提取异常信息
 *
 * @param error 异常
 * @returns 异常信息字符串
 */
function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * 任务行转概要 DTO
 *
 * @param row 任务行
 * @param flowName 流程名
 * @param versionNo 版本号
 * @returns 任务概要点
 */
function toTask(
    row: TaskRow,
    flowName: string,
    versionNo: number,
    parentTitle = '',
    currentNodeName = ''
): Task {
    return {
        id: row.id,
        title: row.title,
        description: row.description,
        flow_id: row.flow_id,
        flow_name: flowName,
        flow_version_id: row.flow_version_id,
        version_no: versionNo,
        status: row.status as TaskStatus,
        current_node_index: row.current_node_index,
        current_node_name: currentNodeName,
        parent_task_id: row.parent_task_id,
        parent_task_title: parentTitle,
        workdir: row.workdir ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
        completed_at: row.completed_at
    }
}

/**
 * 查询任务当前节点的显示名（解析版本快照）
 *
 * @param versionId 版本 ID
 * @param index 节点下标
 * @returns 节点名（取不到返回空串）
 */
function currentNodeNameOf(versionId: number, index: number): string {
    const version = db.select().from(flowVersions).where(eq(flowVersions.id, versionId)).get()
    if (!version) return ''
    try {
        const snapshot = parseSnapshot(version.definition_json)
        return snapshot.nodes[index]?.name ?? ''
    } catch {
        return ''
    }
}

/**
 * 查询父任务标题（无父任务返回空串）
 *
 * @param parentId 父任务 ID
 * @returns 父任务标题
 */
function parentTitleOf(parentId: number | null): string {
    if (!parentId) return ''
    const parent = db.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, parentId)).get()
    return parent?.title ?? ''
}

/**
 * 轨迹事件行转 DTO
 *
 * @param row 事件行
 * @returns 事件 DTO
 */
function toEvent(row: (typeof taskEvents)['$inferSelect']): TaskEvent {
    return {
        id: row.id,
        task_id: row.task_id,
        action: row.action as TaskEvent['action'],
        from_node_index: row.from_node_index,
        to_node_index: row.to_node_index,
        from_node_name: row.from_node_name,
        to_node_name: row.to_node_name,
        remark: row.remark,
        created_at: row.created_at
    }
}

/**
 * 任务日志行转 DTO
 *
 * @param row 日志行
 * @returns 日志 DTO
 */
function toLog(row: (typeof taskLogs)['$inferSelect']): TaskLog {
    return {
        id: row.id,
        task_id: row.task_id,
        task_event_id: row.task_event_id,
        node_key: row.node_key,
        node_name: row.node_name,
        event_type: row.event_type,
        plugin_key: row.plugin_key,
        level: row.level,
        message: row.message,
        created_at: row.created_at
    }
}

/**
 * 插入一条任务轨迹事件
 *
 * @param taskId 任务 ID
 * @param action 动作
 * @param fromIndex 起点下标
 * @param toIndex 终点下标
 * @param fromName 起点节点名
 * @param toName 终点节点名
 * @param remark 备注（可空）
 */
function insertEvent(
    taskId: number,
    action: 'advance' | 'retreat',
    fromIndex: number,
    toIndex: number,
    fromName: string,
    toName: string,
    remark: string
): void {
    db.insert(taskEvents)
        .values({
            task_id: taskId,
            action,
            from_node_index: fromIndex,
            to_node_index: toIndex,
            from_node_name: fromName,
            to_node_name: toName,
            remark
        })
        .run()
}

/**
 * 插入一条任务插件日志
 *
 * @param taskId 任务 ID
 * @param node 快照节点
 * @param log 日志条目
 */
function insertLog(
    taskId: number,
    node: SnapshotNode,
    log: { level: string; message: string; pluginKey: string; eventType: string }
): void {
    db.insert(taskLogs)
        .values({
            task_id: taskId,
            node_key: node.key,
            node_name: node.name,
            event_type: log.eventType,
            plugin_key: log.pluginKey,
            level: log.level,
            message: log.message
        })
        .run()
}
