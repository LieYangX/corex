<!--
    运行机制步骤条（知识库 / 记忆等页「功能说明」弹窗复用）
    竖向步骤：编号圆点 + 图标 + 标题 + 说明，步骤间左侧连接线串起「链路」。
    视觉遵循 COREX FLAT 双主题（main.css 令牌）。
-->
<template>
    <div class="mech-block">
        <div class="mech-head">
            <span class="mech-badge">运行机制</span>
            <span class="mech-tip">{{ tip }}</span>
        </div>
        <div class="mech-steps">
            <div v-for="(step, index) in steps" :key="index" class="mech-step">
                <div class="mech-step-head">
                    <span class="mech-index">{{ index + 1 }}</span>
                    <component :is="step.icon" class="mech-ico" />
                    <span class="mech-title">{{ step.title }}</span>
                </div>
                <p class="mech-sub">{{ step.sub }}</p>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 运行机制步骤条：以「编号 + 图标 + 标题 + 说明」的纵向链路清晰表述后台运转逻辑
 */
import type { Component } from 'vue'

/** 单个机制步骤 */
export interface MechanismStep {
    icon: Component
    title: string
    sub: string
}

/** 组件属性 */
defineProps<{
    /** 机制步骤列表（按运转顺序） */
    steps: MechanismStep[]
    /** 机制一句话总览（标题右侧提示） */
    tip?: string
}>()
</script>

<style scoped>
.mech-block {
    margin-bottom: 16px;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--soft);
}

.mech-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
}

.mech-badge {
    flex-shrink: 0;
    font-size: 11px;
    font-weight: 600;
    color: var(--accent);
    background: var(--accent-pale);
    border-radius: var(--radius-sm);
    padding: 1px 8px;
    letter-spacing: 0.04em;
}

.mech-tip {
    font-size: 11px;
    color: var(--ink-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 步骤列表：左侧连接线串起全部步骤（除最后一步） */
.mech-steps {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-left: 18px;
}

.mech-steps::before {
    content: '';
    position: absolute;
    left: 6px;
    top: 14px;
    bottom: 14px;
    width: 2px;
    border-radius: 1px;
    background: var(--line-strong);
}

.mech-step {
    position: relative;
}

.mech-step-head {
    display: flex;
    align-items: center;
    gap: 7px;
}

.mech-index {
    position: absolute;
    left: -18px;
    top: 2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--bg);
    font-size: 9px;
    font-weight: 700;
    line-height: 1;
}

.mech-ico {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    color: var(--accent);
}

.mech-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.mech-sub {
    margin: 3px 0 0;
    font-size: 11px;
    line-height: 1.7;
    color: var(--ink-soft);
}
</style>
