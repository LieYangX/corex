import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginVue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

export default defineConfig(
    {
        // plugins/ 为随项目分发的运行时插件包（CJS），plugin-sdk/ 为插件工具库，均不参与源码静态检查
        // src/main/laya/vendor/ 为第三方源文件本地副本（laya-ts，Apache-2.0），不做风格检查
        ignores: [
            '**/node_modules',
            '**/dist',
            '**/out',
            '**/data',
            'plugins/**',
            'plugin-sdk/**',
            'src/main/laya/vendor/**'
        ]
    },
    tseslint.configs.recommended,
    eslintPluginVue.configs['flat/recommended'],
    {
        files: ['**/*.vue'],
        languageOptions: {
            parser: vueParser,
            parserOptions: {
                extraFileExtensions: ['.vue'],
                parser: tseslint.parser
            }
        }
    },
    {
        files: ['**/*.{ts,mts,tsx,vue}'],
        rules: {
            'vue/require-default-prop': 'off',
            'vue/multi-word-component-names': 'off',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
            ]
        }
    },
    {
        // 纯 JS 脚本（.mjs）无法书写类型注解，该规则只认 TS 注解、不识别 JSDoc @returns
        files: ['**/*.mjs', '**/*.js'],
        rules: {
            '@typescript-eslint/explicit-function-return-type': 'off'
        }
    },
    eslintConfigPrettier
)
