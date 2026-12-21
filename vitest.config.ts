/**
 * Vitest 单元测试配置
 */

import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
    test: {
        include: ['tests/**/*.test.ts'],
        environment: 'node'
    },
    resolve: {
        alias: {
            '@shared': resolve(__dirname, 'src/shared')
        }
    }
})
