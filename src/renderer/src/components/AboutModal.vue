<!--
    关于应用弹窗
    展示应用简介、按模块分组的能力清单与运行环境版本信息（扁平化双主题规范）
-->
<template>
    <Modal title="关于 CoreX" @close="emit('close')">
        <!-- 品牌区：流体强调卡 -->
        <FluidCard class="about-brand">
            <div class="about-brand-row">
                <img class="about-mark" :src="logoUrl" alt="CoreX" />
                <div class="about-text">
                    <h2 class="about-name">CoreX</h2>
                    <span class="about-caption">知识 · 流程 · 本机 AI 工作台</span>
                </div>
                <span class="about-version">v{{ versions.appVersion || '…' }}</span>
            </div>
        </FluidCard>

        <!-- 简介 -->
        <p class="about-desc">
            本地优先的 AI 协作工作台：文档放进目录就能被任意 AI 检索引用，经验以记忆跨会话沉淀；
            流程与任务把重复工作固化成可回退的执行链，插件随时扩出新能力。 数据全部留在本机，AI
            通过本地 MCP 服务接入，不需要把文件传到云端。
        </p>

        <!-- 能力清单（按模块分组） -->
        <section v-for="group in abilityGroups" :key="group.title" class="ability-group">
            <h3 class="about-section-title">{{ group.title }}</h3>
            <div class="ability-grid">
                <div v-for="item in group.items" :key="item.title" class="ability-item">
                    <span class="ability-icon">
                        <component :is="item.icon" class="ability-ico" />
                    </span>
                    <div class="ability-text">
                        <p class="ability-title">{{ item.title }}</p>
                        <p class="ability-sub">{{ item.sub }}</p>
                    </div>
                </div>
            </div>
        </section>

        <!-- 运行环境 -->
        <div class="env-row">
            <span class="meta-chip">Electron {{ versions.electron }}</span>
            <span class="meta-chip">Chromium {{ versions.chrome }}</span>
            <span class="meta-chip">Node {{ versions.node }}</span>
        </div>

        <template #footer>
            <button class="btn primary" @click="emit('close')">知道了</button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 关于应用弹窗（能力清单按模块分组展示）
 */

import { onMounted, ref } from 'vue'
import type { AppVersions } from '@shared/types'
import {
    IconBookSearch,
    IconBrain,
    IconCheckCircle,
    IconClipboardList,
    IconFileImport,
    IconFileText,
    IconFlag,
    IconLaptop,
    IconLink,
    IconPlay,
    IconPuzzle,
    IconQrcode,
    IconSearch,
    IconSourceBranch,
    IconVectorPolygon,
    IconViewSplitVertical,
    IconWeb
} from './icons'
import Modal from './Modal.vue'
import FluidCard from './fluid/FluidCard.vue'
import { desktopApi } from '../api'
// 程序 logo（与应用打包图标同源 resources/logo.png，经 Vite 处理为资源 URL）
import logoUrl from '../assets/logo.png'

/** 关闭事件 */
const emit = defineEmits<{ close: [] }>()

/** 版本信息 */
const versions = ref<AppVersions>({ appVersion: '', electron: '', chrome: '', node: '' })

/** 能力清单（按模块分组，组内两列排布） */
const abilityGroups = [
    {
        title: '知识与记忆',
        items: [
            {
                title: '混合检索增强',
                sub: '查询改写 → 双路召回 → RRF 融合 → 模型重排 → 分带排序',
                icon: IconBookSearch
            },
            {
                title: '智能向量化',
                sub: '本地嵌入分批入库，表格与超大文件只索引元信息',
                icon: IconVectorPolygon
            },
            {
                title: 'AI 记忆',
                sub: '跨会话原子记忆，相关度门槛召回与自动合并',
                icon: IconBrain
            },
            {
                title: '文档转换',
                sub: 'Word / Excel 转 Markdown，超大表格自动截断保护',
                icon: IconFileImport
            }
        ]
    },
    {
        title: '流程与任务',
        items: [
            {
                title: '流程编排',
                sub: '单线流程 + 节点事件绑定插件，可视化编辑',
                icon: IconFlag
            },
            {
                title: '任务推进',
                sub: '逐节点推进 / 回退，工作目录随任务走',
                icon: IconClipboardList
            },
            {
                title: '执行留痕',
                sub: '按不可变版本快照运行，轨迹与日志可回溯',
                icon: IconPlay
            },
            {
                title: '待办清单',
                sub: '优先级 + 截止日期，与工作台实时同步',
                icon: IconCheckCircle
            }
        ]
    },
    {
        title: '文件与编辑',
        items: [
            {
                title: '文件管理',
                sub: '多标签编辑、拖动标签拆分窗格、查找替换',
                icon: IconFileText
            },
            {
                title: '拆分编辑',
                sub: '标签拖到边缘即分屏，布局随会话记忆',
                icon: IconViewSplitVertical
            },
            {
                title: '版本控制',
                sub: '内置 Git：提交、版本历史、一键回退',
                icon: IconSourceBranch
            },
            {
                title: '全局搜索',
                sub: '点击标题栏的「搜索全部」，跨目录定位文件',
                icon: IconSearch
            }
        ]
    },
    {
        title: '扩展与接入',
        items: [
            {
                title: '插件体系',
                sub: '流程插件 + 内嵌插件页签，声明式权限',
                icon: IconPuzzle
            },
            {
                title: 'MCP 服务',
                sub: '知识库 / 记忆 / 任务 / 浏览器工具供 AI 调用',
                icon: IconLink
            },
            {
                title: '受控浏览器',
                sub: '驱动本机 Chrome / Edge 观察、操作与抓包',
                icon: IconWeb
            },
            {
                title: '局域网传输',
                sub: '手机扫码互传文件、剪贴板与文字',
                icon: IconQrcode
            },
            {
                title: '本地模型',
                sub: 'Laya 决策小模型 + 本机模型 API（127.0.0.1）',
                icon: IconLaptop
            }
        ]
    }
]

/**
 * 加载运行版本信息
 */
onMounted(async () => {
    try {
        versions.value = await desktopApi.app.getVersions()
    } catch {
        // 版本信息加载失败不阻塞弹窗展示
    }
})
</script>

<style scoped>
/*
    品牌区：流体强调卡。底色、圆角、裁剪、文字色由 FluidCard 负责，
    这里只对齐留白与内部排版。
    原来是实心蓝卡（--accent）配 --on-accent 文字，改成流体后底色恒为深色，
    --on-accent 在深色主题下是深色文字，不能再用，文字统一走 --btn-primary-text。
*/
.about-brand {
    --fluid-card-padding: 14px 16px;
    --fluid-card-gap: 0;
    margin-bottom: 14px;
}

.about-brand-row {
    display: flex;
    align-items: center;
    gap: 12px;
}

/* 程序 logo（透明底直接坐在蓝卡上） */
.about-mark {
    display: block;
    width: 38px;
    height: 38px;
    border-radius: var(--radius-sm);
    object-fit: contain;
    flex-shrink: 0;
}

.about-text {
    min-width: 0;
    flex: 1;
}

.about-name {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--btn-primary-text);
    line-height: 1.3;
}

.about-caption {
    font-size: 11px;
    color: var(--btn-primary-text);
    opacity: 0.78;
}

.about-version {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--btn-primary-text);
    border: 1px solid var(--btn-primary-text);
    border-radius: var(--radius-sm);
    padding: 2px 8px;
    flex-shrink: 0;
    opacity: 0.85;
}

/* ---------- 简介 ---------- */
.about-desc {
    margin: 0 0 14px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* ---------- 能力清单（分组 + 两列网格） ---------- */
.ability-group {
    margin-bottom: 12px;
}

.about-section-title {
    margin: 0 0 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-faint);
}

.ability-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 14px;
}

.ability-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-width: 0;
}

.ability-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: var(--radius-sm);
    background: var(--accent-pale);
    color: var(--accent);
    flex-shrink: 0;
}

.ability-ico {
    width: 15px;
    height: 15px;
}

.ability-text {
    min-width: 0;
    padding-top: 1px;
}

.ability-title {
    margin: 0;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink);
}

.ability-sub {
    margin: 1px 0 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--ink-soft);
}

/* 窄屏（小窗 / 窄视口）：能力清单降为单列 */
@media (max-width: 599px) {
    .ability-grid {
        grid-template-columns: minmax(0, 1fr);
    }
}

/* ---------- 运行环境 ---------- */
.env-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 14px;
}

.meta-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--chip-bg);
    padding: 2px 8px;
}
</style>
