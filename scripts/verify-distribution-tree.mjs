import { execFileSync } from 'node:child_process'

const allowedPluginDirectories = new Set([
    '_sdk',
    '_templates',
    'copy-file',
    'mkdir',
    'move-file',
    'open-dir',
    'write-file'
])
const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0')
const unexpected = paths.filter((path) => {
    if (/^(?:data|plugin-data|release-plugins|release-models)\//.test(path)) return true
    if (!path.startsWith('plugins/')) return false
    const [, directory, ...entries] = path.split('/')
    return !allowedPluginDirectories.has(directory) || entries.length === 0
})

if (unexpected.length) {
    console.error('发布源码包含不允许的文件：', unexpected)
    process.exitCode = 1
} else {
    console.log('发布源码的插件与数据目录边界检查通过')
}
