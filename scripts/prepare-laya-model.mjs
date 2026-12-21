/**
 * Laya 本地决策模型制备流水线（下载 → ONNX 导出 → int8 量化 → 打包 → 安装）
 *
 * 浏览器操作的决策模型（Laya）权重与 ONNX 产物都不入 git / 不随安装包分发，
 * 克隆代码后运行本脚本一次性制备：
 *   1) 从 HuggingFace 下载权重（默认 hf-mirror 镜像，可用 --hf-endpoint 覆盖）
 *   2) 官方 export_onnx.py 导出 encoder.onnx + head.onnx（torch + onnx，需联网装依赖）
 *   3) quantize_int8.py 输出 int8 编码器 + fp32/int8 一致性校验（parity.json）
 *   4) 组装并用应用同款 onnxruntime-node 做运行时校验（加载 encoder + head 跑最小前向）
 *   5) 压缩为 release-models/laya-model.zip（应用内「导入模型」使用）
 *   6) 传 --install 时直接落位到应用数据目录（开发与打包环境各一份）
 *
 * 前置依赖（Python 3.10+，仅制备机器需要）：
 *   python -m pip install laya onnx onnxruntime -i https://pypi.tuna.tsinghua.edu.cn/simple
 *
 * 用法：
 *   node scripts/prepare-laya-model.mjs                  # 全流程（官方零样本版，浏览器决策不可用，仅备查）
 *   node scripts/prepare-laya-model.mjs --repo cklxx/laya-browser --model v10s --install   # 浏览器微调版（推荐）
 *   node scripts/prepare-laya-model.mjs --install        # 额外安装到应用数据目录
 *   node scripts/prepare-laya-model.mjs --skip-quantize  # 仅 fp32（约 1.3GB）
 *   node scripts/prepare-laya-model.mjs --skip-runtime-verify  # 跳过 onnxruntime-node 运行时校验
 *   node scripts/prepare-laya-model.mjs --force          # 忽略已有产物强制重跑
 *   node scripts/prepare-laya-model.mjs --model english  # 英文版（官方仓库子目录）
 *
 * 推荐：浏览器决策必须用官方微调 checkpojnt（零样本元素 top-1 仅 0.10，实测不可用）：
 *   --repo cklxx/laya-browser --model v10s（322M 多语言，格式 v3，元素 0.63 / 操作 0.89）
 */

import {
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 项目根目录 */
const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

/** 工作目录（下载 / ONNX 中间产物，data/ 已在 .gitignore 忽略） */
const defaultWorkDir = join(root, 'data', 'laya-export')

/** 分发输出目录（同知识库模型，已在 .gitignore 忽略） */
const releaseDir = join(root, 'release-models')

/** 权重仓库与默认子目录 */
const REPO = 'convaiinnovations/laya'

/** 最终模型必需文件（与应用侧安装校验清单 src/main/laya/laya-model.ts 保持一致） */
const MODEL_FILES = ['encoder.onnx', 'head.onnx', 'tokenizer.json', 'rl_agent_config.json']

/** 可选伴随文件（大模型导出会拆 external data，如 encoder.onnx.data，必须随模型一起打包分发） */
const SIDECAR_FILES = ['encoder.onnx.data', 'head.onnx.data']

/**
 * 判断目录中的模型产物是否完整（必需文件齐全；仅 encoder.onnx 存在视为上次中断的残留）
 *
 * @param dir 目录
 * @returns 是否完整
 */
function artifactsComplete(dir) {
    return MODEL_FILES.every((name) => existsSync(join(dir, name)))
}

/**
 * 解析命令行参数
 *
 * @returns 参数对象
 */
function parseArgs() {
    const args = process.argv.slice(2)
    const value = (flag, fallback) => {
        const index = args.indexOf(flag)
        return index >= 0 && args[index + 1] ? args[index + 1] : fallback
    }
    return {
        repo: value('--repo', REPO),
        model: value('--model', 'multilingual'),
        workDir: resolve(value('--work-dir', defaultWorkDir)),
        hfEndpoint: value('--hf-endpoint', process.env.HF_MIRROR || 'https://hf-mirror.com'),
        skipQuantize: args.includes('--skip-quantize'),
        skipRuntimeVerify: args.includes('--skip-runtime-verify'),
        install: args.includes('--install'),
        force: args.includes('--force')
    }
}

/**
 * 探测可用的 Python 命令（python / py -3）
 *
 * @returns 命令与前置参数（未找到返回 null）
 */
function detectPython() {
    for (const candidate of [
        { cmd: 'python', prefix: [] },
        { cmd: 'py', prefix: ['-3'] }
    ]) {
        const probe = spawnSync(candidate.cmd, [...candidate.prefix, '--version'], {
            encoding: 'utf-8',
            windowsHide: true
        })
        if (probe.status === 0) {
            return candidate
        }
    }
    return null
}

/**
 * 运行一步命令（继承终端输出，便于观察进度）
 *
 * @param label 步骤名
 * @param cmd 命令
 * @param cmdArgs 参数
 * @param env 附加环境变量
 */
function run(label, cmd, cmdArgs, env) {
    console.log(`\n[Laya模型] ${label}`)
    console.log(`[Laya模型] > ${cmd} ${cmdArgs.join(' ')}`)
    execFileSync(cmd, cmdArgs, {
        stdio: 'inherit',
        windowsHide: true,
        env: { ...process.env, ...env }
    })
}

/**
 * 格式化文件大小
 *
 * @param bytes 字节数
 * @returns 人读文本
 */
function formatSize(bytes) {
    if (bytes >= 1024 * 1024 * 1024) {
        return `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`
    }
    return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/**
 * 汇总目录体积
 *
 * @param dir 目录
 * @returns 字节数
 */
function directorySize(dir) {
    let total = 0
    for (const name of [...MODEL_FILES, ...SIDECAR_FILES]) {
        const file = join(dir, name)
        if (existsSync(file)) {
            total += statSync(file).size
        }
    }
    return total
}

/**
 * 运行时校验：用应用同款 onnxruntime-node 加载 encoder + head 并跑一次最小前向
 *
 * 校验的是产物在「应用实际运行时」可用（外部数据解析 / opset 兼容 / 平台二进制），
 * 与 Python 侧的 torch↔ONNX 数值校验互补；失败即中止打包，避免分发坏产物。
 *
 * @param dir 模型目录（encoder.onnx / head.onnx）
 */
async function verifyRuntime(dir) {
    console.log('\n[Laya模型] 4/5 运行时校验（onnxruntime-node，应用同款运行时）…')
    const ortModule = await import('onnxruntime-node')
    const ort = ortModule.default ?? ortModule
    const encoder = await ort.InferenceSession.create(join(dir, 'encoder.onnx'))
    const head = await ort.InferenceSession.create(join(dir, 'head.onnx'))
    const seq = 16
    const ones = (length) => BigInt64Array.from({ length }, () => 1n)
    const inputIds = new ort.Tensor('int64', ones(seq), [1, seq])
    const attentionMask = new ort.Tensor('int64', ones(seq), [1, seq])
    const hidden = (await encoder.run({ input_ids: inputIds, attention_mask: attentionMask }))
        .last_hidden_state
    const result = await head.run({
        hidden_states: hidden,
        marker_pos: new ort.Tensor('int64', BigInt64Array.from([1n, 2n]), [1, 2]),
        marker_mask: new ort.Tensor('bool', Uint8Array.from([1, 1]), [1, 2]),
        qtype: new ort.Tensor('int64', BigInt64Array.from([0n]), [1, 1]),
        attention_mask: attentionMask
    })
    console.log(
        `[Laya模型] 运行时校验通过：encoder→${JSON.stringify(hidden.dims)}，` +
            `head logits=${JSON.stringify(result.logits.dims)}`
    )
}

const options = parseArgs()

// ---------------------------------------------------------------------------
// 0) 环境检查
// ---------------------------------------------------------------------------

const python = detectPython()
if (!python) {
    console.error(
        '[Laya模型] 未找到 Python。请安装 Python 3.10+ 后重试：https://www.python.org/downloads/'
    )
    process.exit(1)
}
const py = [...python.prefix]
const depCheck = spawnSync(
    python.cmd,
    [...py, '-c', 'import laya, torch, onnx, onnxruntime; print("deps ok")'],
    { encoding: 'utf-8', windowsHide: true }
)
if (depCheck.status !== 0) {
    console.error(
        '[Laya模型] 缺少 Python 依赖（laya / torch / onnx / onnxruntime）。请先安装：\n' +
            '  python -m pip install laya onnx onnxruntime -i https://pypi.tuna.tsinghua.edu.cn/simple'
    )
    process.exit(1)
}
console.log(`[Laya模型] Python：${python.cmd} ${py.join(' ')} | 镜像：${options.hfEndpoint}`)

/** HF 下载环境（镜像 + 关闭 xet / 符号链接告警，兼容国内镜像） */
const hfEnv = {
    HF_ENDPOINT: options.hfEndpoint,
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
    PYTHONIOENCODING: 'utf-8'
}

const fp32Dir = join(options.workDir, 'onnx-fp32')
const int8Dir = join(options.workDir, 'onnx-int8')
const finalDir = join(options.workDir, 'laya-model')
const zipPath = join(releaseDir, 'laya-model.zip')

/**
 * 来源指纹（repo + checkpoint 子目录）：工作目录里的旧产物只在同源时可复用，
 * 换 checkpoint（如零样本 multilingual → 微调 v10s）自动完整重跑，避免误用旧模型。
 */
const sourceMarker = join(options.workDir, 'source.json')
const currentSource = { repo: options.repo, model: options.model }
let sourceMatches = false
try {
    sourceMatches =
        JSON.stringify(JSON.parse(readFileSync(sourceMarker, 'utf-8'))) ===
        JSON.stringify(currentSource)
} catch {
    sourceMatches = false
}
const effectiveForce = options.force || !sourceMatches
if (
    !sourceMatches &&
    (existsSync(join(fp32Dir, 'encoder.onnx')) || existsSync(join(int8Dir, 'encoder.onnx')))
) {
    console.log(
        `[Laya模型] 工作目录来自其它 checkpoint，将完整重跑（目标：${options.repo}/${options.model}）`
    )
}

// ---------------------------------------------------------------------------
// 1) 权重下载 + ONNX 导出
// ---------------------------------------------------------------------------

if (!effectiveForce && artifactsComplete(fp32Dir)) {
    console.log(`[Laya模型] 跳过导出（已存在且完整）：${fp32Dir}（--force 可重跑）`)
} else {
    if (existsSync(join(fp32Dir, 'encoder.onnx'))) {
        console.log('[Laya模型] 已有导出不完整（可能上次中断），本步完整重跑…')
    }
    const exportArgs = [
        ...py,
        join(root, 'scripts', 'laya-export', 'export_onnx.py'),
        '--repo',
        options.repo,
        '--out-dir',
        fp32Dir
    ]
    if (options.model !== 'english') {
        exportArgs.push('--subfolder', options.model)
    }
    run(
        `1/5 下载权重并导出 ONNX（${options.repo}/${options.model}，首次约 0.7-1.3GB 下载）`,
        python.cmd,
        exportArgs,
        hfEnv
    )
    // 导出成功后记录来源指纹（供后续跳过判断）
    writeFileSync(sourceMarker, JSON.stringify(currentSource, null, 2))
}

// ---------------------------------------------------------------------------
// 2) int8 量化 + 一致性校验
// ---------------------------------------------------------------------------

let sourceDir = fp32Dir
if (options.skipQuantize) {
    console.log('[Laya模型] 跳过量化（--skip-quantize），使用 fp32 产物')
} else if (!effectiveForce && artifactsComplete(int8Dir)) {
    console.log(`[Laya模型] 跳过量化（已存在且完整）：${int8Dir}（--force 可重跑）`)
    sourceDir = int8Dir
} else {
    run('2/5 int8 量化 + 一致性校验', python.cmd, [
        ...py,
        join(root, 'scripts', 'laya-export', 'quantize_int8.py'),
        '--src',
        fp32Dir,
        '--out',
        int8Dir,
        '--strict'
    ])
    sourceDir = int8Dir
}

// ---------------------------------------------------------------------------
// 3) 组装最终模型目录（固定文件名，供应用安装校验）
// ---------------------------------------------------------------------------

console.log(`\n[Laya模型] 3/5 组装模型目录：${finalDir}`)
rmSync(finalDir, { recursive: true, force: true })
mkdirSync(finalDir, { recursive: true })
for (const name of [...MODEL_FILES, ...SIDECAR_FILES, 'parity.json']) {
    const file = join(sourceDir, name)
    if (existsSync(file)) {
        copyFileSync(file, join(finalDir, name))
    }
}
const missing = MODEL_FILES.filter((name) => !existsSync(join(finalDir, name)))
if (missing.length) {
    console.error(`[Laya模型] 组装失败，缺少：${missing.join('、')}`)
    process.exit(1)
}

// 微调 checkpoint（如 v10s）记录 head_max_len_train；TS 引擎构造时读取 head_max_len，在此归一
const configPath = join(finalDir, 'rl_agent_config.json')
if (existsSync(configPath)) {
    const config = JSON.parse(readFileSync(configPath, 'utf-8'))
    if (config.head_max_len_train && config.head_max_len !== config.head_max_len_train) {
        config.head_max_len = config.head_max_len_train
        writeFileSync(configPath, JSON.stringify(config, null, 2))
        console.log(
            `[Laya模型] 已归一 head_max_len = ${config.head_max_len}（来自 head_max_len_train）`
        )
    }
}
console.log(`[Laya模型] 模型体积：${formatSize(directorySize(finalDir))}`)

// ---------------------------------------------------------------------------
// 4) 运行时校验（应用同款 onnxruntime-node：加载 encoder + head 跑最小前向）
// ---------------------------------------------------------------------------

if (options.skipRuntimeVerify) {
    console.log('[Laya模型] 跳过运行时校验（--skip-runtime-verify）')
} else {
    try {
        await verifyRuntime(finalDir)
    } catch (error) {
        console.error(
            `[Laya模型] 运行时校验失败：${error instanceof Error ? error.message : String(error)}`
        )
        console.error('[Laya模型] 产物不可用，已中止打包（可用 --skip-runtime-verify 跳过）')
        process.exit(1)
    }
}

// ---------------------------------------------------------------------------
// 5) 压缩分发包（zip 内保留 laya-model 顶层目录，应用安装端自动识别）
// ---------------------------------------------------------------------------

// 始终重打包：校验 / 安装中断后 finalDir 可能已更新而 zip 仍是旧的，压缩耗时可接受
console.log('\n[Laya模型] 5/5 压缩分发包（约 1-3 分钟）…')
mkdirSync(releaseDir, { recursive: true })
rmSync(zipPath, { force: true })
execFileSync(
    'powershell.exe',
    [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${finalDir}' -DestinationPath '${zipPath}' -CompressionLevel Fastest`
    ],
    { stdio: 'inherit', windowsHide: true }
)
console.log(`[Laya模型] 分发包：${zipPath}（${formatSize(statSync(zipPath).size)}）`)

// ---------------------------------------------------------------------------
// 6) 可选安装：开发数据目录 + 打包应用数据目录
// ---------------------------------------------------------------------------

if (options.install) {
    const targets = [
        join(root, 'data', 'models', 'laya-model'),
        process.env.APPDATA
            ? join(process.env.APPDATA, 'CoreX', 'data', 'models', 'laya-model')
            : null
    ].filter(Boolean)
    for (const target of targets) {
        cpSync(finalDir, target, { recursive: true, force: true })
        console.log(`[Laya模型] 已安装：${target}`)
    }
}

console.log('\n[Laya模型] 全部完成')
console.log('  应用内使用：智能体设置 → 浏览器 → 导入模型（选择 release-models/laya-model.zip）')
console.log('  命令行验证：npm run laya:smoke')
