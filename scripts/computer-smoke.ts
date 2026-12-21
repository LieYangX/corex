/**
 * 桌面操作助手冒烟测试
 *
 * 落盘 helper.ps1 并启动常驻助手，验证 ping 与截图两条链路是否可用。
 * 用法：npx tsx --tsconfig tsconfig.node.json scripts/computer-smoke.ts
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { HELPER_SCRIPT } from '../src/main/computer/helper-script'

/** 助手响应 */
interface Reply {
    id: number
    ok: boolean
    data?: Record<string, unknown>
    error?: string
}

const dir = join(process.cwd(), 'data', 'computer')
mkdirSync(join(dir, 'shots'), { recursive: true })
const scriptPath = join(dir, 'helper.ps1')
writeFileSync(scriptPath, `\uFEFF${HELPER_SCRIPT}`, 'utf-8')

const pwsh7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows'
const legacy = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const executable = existsSync(pwsh7) ? pwsh7 : legacy

console.log(`[smoke] 使用 PowerShell：${executable}`)
const child = spawn(
    executable,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
)

const reader = createInterface({ input: child.stdout })
const pending = new Map<number, (reply: Reply) => void>()
let seq = 0

reader.on('line', (line: string) => {
    const text = line.trim()
    if (!text) {
        return
    }
    try {
        const reply = JSON.parse(text) as Reply
        pending.get(reply.id)?.(reply)
        pending.delete(reply.id)
    } catch {
        console.log(`[smoke] 非 JSON 输出：${text}`)
    }
})

child.stderr.on('data', (chunk: Buffer) => {
    process.stderr.write(`[helper.stderr] ${chunk.toString('utf-8')}`)
})

/**
 * 发送一条命令
 *
 * @param cmd 命令名
 * @param payload 参数
 * @returns 业务数据
 */
function call(
    cmd: string,
    payload: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
    const id = ++seq
    return new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => {
            pending.delete(id)
            rejectPromise(new Error(`超时：${cmd}`))
        }, 20000)
        pending.set(id, (reply) => {
            clearTimeout(timer)
            if (reply.ok) {
                resolvePromise(reply.data ?? {})
            } else {
                rejectPromise(new Error(reply.error ?? `${cmd} 失败`))
            }
        })
        child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`)
    })
}

/**
 * 跑完整条冒烟链路
 */
async function main(): Promise<void> {
    try {
        const pong = await call('ping')
        console.log('[smoke] ping 通过', pong)

        const info = await call('info')
        console.log('[smoke] 屏幕信息', info)

        const shotPath = join(dir, 'shots', 'smoke.png')
        const shot = await call('screenshot', { path: shotPath })
        const size = statSync(shotPath).size
        console.log(`[smoke] 截图成功 ${JSON.stringify(shot)}，文件 ${Math.round(size / 1024)}KB`)
        // 不测鼠标与键盘：冒烟只验证进程与截图链路，避免测试动作干扰用户当前操作
    } catch (error) {
        console.error('[smoke] 失败：', error instanceof Error ? error.message : error)
        process.exitCode = 1
    } finally {
        child.stdin.end()
        child.kill()
    }
}

void main()
