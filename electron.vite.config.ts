/**
 * electron-vite 构建配置
 * main / preload / renderer 三段式配置
 */

import { resolve, join } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { copyFileSync, mkdirSync, readdirSync, existsSync } from 'fs'

/** 将迁移 SQL 文件复制到输出目录 */
function doCopyMigrationFiles(): void {
    const srcDir = resolve(__dirname, 'src/main/database/drizzle/migrations')
    const outDir = resolve(__dirname, 'out/main/database/drizzle/migrations')
    if (!existsSync(srcDir)) {
        console.log('[copy-migration-files] 源目录不存在，跳过')
        return
    }
    mkdirSync(outDir, { recursive: true })
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.sql'))
    for (const file of files) {
        copyFileSync(join(srcDir, file), join(outDir, file))
        console.log(`[copy-migration-files] 已复制 ${file}`)
    }
}

/**
 * 将应用图标资源复制到渲染层 public（启动遮罩引用）
 *
 * 主进程侧图标（窗口 / 托盘 / 传输页）不读此副本，统一走 utils/app-icon.ts 的
 * resolveAppIconPath（开发取项目 resources，打包取 extraResources 的资源根目录）
 */
function doCopyResourceAsset(): void {
    const logoPath = resolve(__dirname, 'resources/logo.png')
    if (!existsSync(logoPath)) {
        console.log('[copy-resource-asset] 源图标不存在，跳过')
        return
    }
    // 渲染层启动遮罩：同步到 public，开发模式由 Vite 以 /logo.png 提供，构建时复制进 out/renderer
    const publicDir = resolve(__dirname, 'src/renderer/public')
    mkdirSync(publicDir, { recursive: true })
    copyFileSync(logoPath, join(publicDir, 'logo.png'))
    console.log('[copy-resource-asset] 已复制 logo.png（renderer/public）')
}

/** 将手机端传输页面复制到输出目录（局域网服务运行时读取，不经渲染层构建） */
function doCopyTransferWeb(): void {
    const srcDir = resolve(__dirname, 'src/main/transfer/web')
    const outDir = resolve(__dirname, 'out/main/transfer-web')
    if (!existsSync(srcDir)) {
        console.log('[copy-transfer-web] 源目录不存在，跳过')
        return
    }
    mkdirSync(outDir, { recursive: true })
    const files = readdirSync(srcDir)
    for (const file of files) {
        copyFileSync(join(srcDir, file), join(outDir, file))
        console.log(`[copy-transfer-web] 已复制 ${file}`)
    }
}

/** 构建或开发模式下复制静态资源（迁移 SQL + 应用图标 + 手机端传输页） */
function copyStaticFilesPlugin(): {
    name: string
    writeBundle: () => void
    buildStart: () => void
} {
    return {
        name: 'copy-static-files',
        writeBundle() {
            doCopyMigrationFiles()
            doCopyResourceAsset()
            doCopyTransferWeb()
        },
        buildStart() {
            doCopyMigrationFiles()
            doCopyResourceAsset()
            doCopyTransferWeb()
        }
    }
}

export default defineConfig({
    main: {
        resolve: {
            alias: {
                '@shared': resolve('src/shared')
            }
        },
        // 主进程多入口：RAG 改写 / 重排 / 嵌入与 Laya 推理子进程独立产物（utilityProcess.fork 加载）
        build: {
            rollupOptions: {
                input: {
                    index: resolve('src/main/index.ts'),
                    'rag-rewrite-worker': resolve('src/main/rag/rewrite/worker.ts'),
                    'rag-rerank-worker': resolve('src/main/rag/rerank/worker.ts'),
                    'rag-embed-worker': resolve('src/main/rag/embed/worker.ts'),
                    'laya-worker': resolve('src/main/laya/laya-worker.ts')
                }
            }
        },
        plugins: [externalizeDepsPlugin(), copyStaticFilesPlugin()]
    },
    preload: {
        resolve: {
            alias: {
                '@shared': resolve('src/shared')
            }
        },
        plugins: [externalizeDepsPlugin()]
    },
    renderer: {
        resolve: {
            alias: {
                '@renderer': resolve('src/renderer/src'),
                '@shared': resolve('src/shared'),
                // 让 runtime 编译 icons.ts 里 template 形式的图标组件（Electron 打包后同样生效）
                vue: 'vue/dist/vue.esm-bundler.js'
            }
        },
        plugins: [vue()]
    }
})
