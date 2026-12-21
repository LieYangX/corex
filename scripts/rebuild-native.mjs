/**
 * 切换 better-sqlite3 原生二进制到指定运行时 ABI（node / electron）
 *
 * 为什么必须走 prebuild-install（本机踩坑记录）：
 * - `npm rebuild better-sqlite3` 直接用 node-gyp 编译（本机无 VS 工具链 → 失败）
 * - `electron-builder install-app-deps`（@electron/rebuild）在本机可能"静默空转"：
 *   报告 finished，但二进制时间戳未变、ABI 未切换（无报错，极难发现）
 * - `prebuild-install` 从"当前目录"的 package.json 读包名（`--directory` 参数无效），
 *   所以必须在 node_modules/better-sqlite3 目录内执行
 *
 * 切换完成后在目标运行时里真实加载一次模块做 ABI 验证，失败以非零码退出。
 *
 * 用法：node scripts/rebuild-native.mjs <node|electron>
 */
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const runtime = process.argv[2]

if (runtime !== 'node' && runtime !== 'electron') {
    console.error('用法：node scripts/rebuild-native.mjs <node|electron>')
    process.exit(1)
}

const pkgDir = join(root, 'node_modules', 'better-sqlite3')
if (!existsSync(pkgDir)) {
    console.error('未找到 node_modules/better-sqlite3，请先执行 npm install')
    process.exit(1)
}

const require = createRequire(import.meta.url)

// 目标版本：Electron 取已安装的 electron 版本号；Node 取当前 node 版本号
const target =
    runtime === 'electron'
        ? JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8'))
              .version
        : process.version.replace(/^v/, '')

// 解析 prebuild-install 入口（可能被提升到根 node_modules，两个位置都找）
const piPkgPath = require.resolve('prebuild-install/package.json', { paths: [pkgDir, root] })
const piPkg = JSON.parse(readFileSync(piPkgPath, 'utf8'))
const piBinRel = typeof piPkg.bin === 'string' ? piPkg.bin : piPkg.bin['prebuild-install']
const piBin = join(dirname(piPkgPath), piBinRel)

console.log(`[rebuild-native] better-sqlite3 → ${runtime} ${target} (${process.arch})`)

// Windows 上运行中的应用会锁住原生模块（EBUSY）：先等句柄释放，避免"刚发起就失败"
const binary = join(pkgDir, 'build', 'Release', 'better_sqlite3.node')
const lockDeadline = Date.now() + 15_000
while (existsSync(binary) && Date.now() < lockDeadline) {
    try {
        // 可写打开成功即代表没有被其它进程占用（加载中的 DLL 无法可写打开）
        closeSync(openSync(binary, 'r+'))
        break
    } catch (error) {
        const code = error && typeof error === 'object' ? error.code : undefined
        if (code !== 'EBUSY' && code !== 'EPERM') {
            break
        }
        console.log('[rebuild-native] 原生模块被占用（应用可能正在运行），等待释放…')
        await new Promise((resolve) => setTimeout(resolve, 1000))
    }
}

const install = spawnSync(
    process.execPath,
    [
        piBin,
        `--runtime=${runtime}`,
        `--target=${target}`,
        `--arch=${process.arch}`,
        '--tag-prefix=v',
        '--force'
    ],
    { cwd: pkgDir, stdio: 'inherit' }
)
if (install.status !== 0) {
    console.error(
        '[rebuild-native] prebuild-install 失败：若 CoreX 应用正在运行请先关闭（Windows 会锁住原生模块）；否则请检查网络 / 镜像配置后重试'
    )
    process.exit(install.status ?? 1)
}

// ABI 验证：在目标运行时里真实加载模块（模块解析基于 root，故 cwd 固定为项目根）
const check = "require('better-sqlite3')(':memory:')"
const verify =
    runtime === 'electron'
        ? spawnSync(require('electron'), ['-e', check], {
              cwd: root,
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
              stdio: 'inherit'
          })
        : spawnSync(process.execPath, ['-e', check], { cwd: root, stdio: 'inherit' })

if (verify.status !== 0) {
    console.error(`[rebuild-native] ABI 验证失败（${runtime}）：二进制未正确切换`)
    process.exit(verify.status ?? 1)
}
console.log(`[rebuild-native] 完成：better-sqlite3 已切到 ${runtime} ABI`)
