/**
 * 系统字体枚举服务
 *
 * 为设置页「全局字体」提供系统已安装字体族名列表：
 * Windows 走注册表（HKLM / HKCU 的 Fonts 键 + 用户级字体目录兜底），
 * macOS 走 system_profiler，Linux 走 fc-list；
 * 枚举结果带 10 分钟模块级缓存，避免设置页反复打开时重复调用系统命令。
 */

import { execFile } from 'node:child_process'

/** 字体列表缓存有效期（毫秒） */
const FONT_CACHE_TTL = 10 * 60 * 1000

/** 字体名最大长度（防御异常注册表项） */
const FONT_NAME_MAX = 100

/** 字体枚举缓存（列表 + 抓取时间戳） */
let fontCache: { fonts: string[]; at: number } | null = null

/**
 * 列出系统已安装字体族名（去重 + 排序）
 *
 * 任一平台枚举失败时返回空数组（不阻塞调用方）；
 * 结果缓存在模块级（10 分钟），新装字体后稍候或重启应用即可看到。
 *
 * @returns 字体族名列表
 */
export async function listSystemFonts(): Promise<string[]> {
    const now = Date.now()
    if (fontCache && now - fontCache.at < FONT_CACHE_TTL) {
        return fontCache.fonts
    }
    let fonts: string[] = []
    try {
        if (process.platform === 'win32') {
            fonts = await listWindowsFonts()
        } else if (process.platform === 'darwin') {
            fonts = await listMacFonts()
        } else {
            fonts = await listLinuxFonts()
        }
    } catch {
        // 枚举失败静默降级为空列表，字体设置弹窗展示空态即可
        fonts = []
    }
    fontCache = { fonts, at: now }
    return fonts
}

/**
 * 归一化字体名：去空白、去重、过滤异常项，按中文习惯排序
 *
 * @param names 原始字体名
 * @returns 清洗后的字体族名列表
 */
function normalizeFonts(names: string[]): string[] {
    const seen = new Set<string>()
    const result: string[] = []
    for (const raw of names) {
        const name = raw.trim()
        if (!name || name.length > FONT_NAME_MAX || seen.has(name)) {
            continue
        }
        seen.add(name)
        result.push(name)
    }
    return result.sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

/**
 * 执行一次 PowerShell 脚本并解析其 JSON 输出
 *
 * 脚本开头强制 stdout 使用 UTF-8：Windows PowerShell 5.1 重定向输出时
 * 默认按系统代码页（中文系统 GBK）编码，中文字体名会被 Node 按 utf8
 * 解码成乱码；-EncodedCommand（Base64 UTF-16LE）规避引号转义。
 *
 * @param script PowerShell 脚本
 * @returns 解析后的 JSON 值
 */
function runPowerShellJson(script: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const encoded = Buffer.from(script, 'utf16le').toString('base64')
        execFile(
            'powershell.exe',
            ['-NoProfile', '-EncodedCommand', encoded],
            { windowsHide: true, timeout: 20000 },
            (error, stdout) => {
                if (error) {
                    reject(error)
                    return
                }
                try {
                    // PowerShell 5.1 的 UTF-8 输出可能带 BOM，解析前剥离
                    resolve(JSON.parse(stdout.replace(/^\uFEFF/, '')))
                } catch {
                    reject(new Error('解析 PowerShell 字体输出失败'))
                }
            }
        )
    })
}

/**
 * Windows：从注册表枚举已安装字体
 *
 * 字体族名记录在注册表 Fonts 键（值名为「字体名 (TrueType)」等形式），
 * 部分条目是复合家族（如「Arial & Arial Black」），按 & 拆分；
 * 用户级字体目录（Win10 1809+ 的 %LOCALAPPDATA%\Microsoft\Windows\Fonts）
 * 中未登记注册表的字体按文件名兜底收录。
 *
 * @returns 字体族名列表
 */
async function listWindowsFonts(): Promise<string[]> {
    const script = [
        // 强制 stdout 按 UTF-8 输出（PowerShell 5.1 重定向默认系统代码页）
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$names = New-Object System.Collections.Generic.HashSet[string]',
        'function Add-FontNames($props) {',
        '    foreach ($name in $props.PSObject.Properties.Name) {',
        '        if ($name -like "PS*") { continue }',
        '        $clean = ($name -replace " \\(.*\\)$", "").Trim()',
        '        foreach ($part in ($clean -split "&")) {',
        '            $part = $part.Trim()',
        '            if ($part.Length -gt 0) { [void]$names.Add($part) }',
        '        }',
        '    }',
        '}',
        "Add-FontNames (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts' -ErrorAction SilentlyContinue)",
        "Add-FontNames (Get-ItemProperty 'HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts' -ErrorAction SilentlyContinue)",
        '$userFontDir = Join-Path $env:LOCALAPPDATA "Microsoft\\Windows\\Fonts"',
        'if (Test-Path $userFontDir) {',
        '    Get-ChildItem -Path $userFontDir -File -ErrorAction SilentlyContinue |',
        '        Where-Object { $_.Extension -in ".ttf", ".otf", ".ttc" } |',
        '        ForEach-Object { [void]$names.Add([System.IO.Path]::GetFileNameWithoutExtension($_.Name)) }',
        '}',
        '$names | ConvertTo-Json'
    ].join('\n')
    const parsed = await runPowerShellJson(script)
    return normalizeFonts(Array.isArray(parsed) ? (parsed as string[]) : [])
}

/**
 * macOS：经 system_profiler 枚举字体族名
 *
 * @returns 字体族名列表
 */
async function listMacFonts(): Promise<string[]> {
    return new Promise((resolve, reject) => {
        execFile(
            'system_profiler',
            ['SPFontsDataType', '-json'],
            { timeout: 30000 },
            (error, stdout) => {
                if (error) {
                    reject(error)
                    return
                }
                try {
                    const data = JSON.parse(stdout) as {
                        SPFontsDataType?: Array<{ family?: string }>
                    }
                    const families = (data.SPFontsDataType ?? []).map((item) => item.family ?? '')
                    resolve(normalizeFonts(families))
                } catch {
                    reject(new Error('解析 system_profiler 输出失败'))
                }
            }
        )
    })
}

/**
 * Linux：经 fc-list 枚举字体族名
 *
 * @returns 字体族名列表
 */
async function listLinuxFonts(): Promise<string[]> {
    return new Promise((resolve, reject) => {
        execFile(
            'fc-list',
            [':', 'family', '-f', '%{family}\n'],
            { timeout: 15000 },
            (error, stdout) => {
                if (error) {
                    reject(error)
                    return
                }
                // 一行可能含多个族名（逗号分隔）
                const families = stdout.split(/\r?\n/).flatMap((line) => line.split(','))
                resolve(normalizeFonts(families))
            }
        )
    })
}

/**
 * 清理字体枚举缓存（测试用）
 */
export function clearFontCache(): void {
    fontCache = null
}
