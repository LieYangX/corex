/**
 * 插件脚手架：按类型生成新插件包目录
 *
 * 用法：
 *   npm run plugin:new -- --type embed <key>
 *   npm run plugin:new -- <key>            （--type 缺省 embed）
 *   node scripts/plugin-scaffold.mjs --type flow demo.logger
 *
 * 从 plugins/_templates/<type>/ 复制骨架（含 manifest.json + index.js，embed 另含 page/），
 * 自动把 __KEY__ 占位替换为实际 key，并补充 plugin-sdk.js 工具。
 * 修改后到插件管理页「导入插件」即可加载。
 */

import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 项目根目录（脚本位于 scripts/ 下，向上取一级）
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

/** 支持的类型清单（插件系统只有 flow / embed 两类） */
const SUPPORTED_TYPES = ['embed', 'flow']

/** 需要通过文件内容替换的模板文件（存在才处理） */
const TEXT_FILES = ['manifest.json', 'index.js', 'page/index.html']

/**
 * 解析命令行参数：--type <type> 与位置参数 <key>
 *
 * @param {string[]} args 命令行参数
 * @returns {{ type: string, key: string }} 解析结果
 */
function parseArgs(args) {
    let type = 'embed'
    let key = ''
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--type') {
            type = args[++i] ?? ''
        } else if (!key) {
            key = args[i]
        }
    }
    return { type, key }
}

const { type, key } = parseArgs(process.argv.slice(2))

if (!key || !/^[A-Za-z0-9_.-]+$/.test(key)) {
    console.error(`用法: npm run plugin:new -- [--type <${SUPPORTED_TYPES.join('|')}>] <插件key>`)
    console.error(
        '插件 key 仅允许字母数字 . _ -，示例：npm run plugin:new -- --type embed demo.tool'
    )
    process.exit(1)
}
if (!SUPPORTED_TYPES.includes(type)) {
    console.error(`不支持的插件类型：${type}（可选：${SUPPORTED_TYPES.join(' / ')}）`)
    process.exit(1)
}

const templateDir = join(root, 'plugins', '_templates', type)
const sdkSource = join(root, 'plugins', '_templates', '_sdk', 'plugin-sdk.js')
const targetDir = join(root, 'plugins', key)

if (!existsSync(templateDir)) {
    console.error(`模板目录不存在: ${templateDir}`)
    process.exit(1)
}
if (existsSync(targetDir)) {
    console.error(`插件目录已存在: ${targetDir}`)
    process.exit(1)
}

// 复制模板骨架（manifest.json + index.js + embed 的 page/）
cpSync(templateDir, targetDir, { recursive: true })

// 替换 __KEY__ 占位为实际 key
for (const name of TEXT_FILES) {
    const file = join(targetDir, name)
    if (existsSync(file)) {
        const content = readFileSync(file, 'utf-8').replaceAll('__KEY__', key)
        writeFileSync(file, content, 'utf-8')
    }
}

// 补充 plugin-sdk.js 纯工具
if (existsSync(sdkSource)) {
    cpSync(sdkSource, join(targetDir, 'plugin-sdk.js'))
}

console.log(`已创建 ${type} 插件包: ${targetDir}`)
console.log('下一步：')
console.log(
    `  1. 修改 manifest.json（key 已设为 ${key}，补 name / description / permissions / 表单定义）`
)
console.log('  2. 修改 index.js（实现对应入口函数；embed 实现 invoke，页面动作走 kit.call）')
console.log(
    type === 'embed'
        ? '  3. 修改 page/index.html（页面用 corex-plugin://__sdk__/kit.js 与宿主通信）'
        : '  3. 到流程编辑器把插件绑定到节点事件'
)
console.log('  4. 到插件管理页点击「导入插件」，选择该目录')
