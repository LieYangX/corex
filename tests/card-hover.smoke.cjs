/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require('playwright-core')

const origin = 'http://card-hover.test'
const assets = resolve(__dirname, '../src/renderer/src/assets')
const html = `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="/main.css">
<link rel="stylesheet" href="/card-art.css">
<style>
    body { display: grid; gap: 8px; align-content: start; font-family: sans-serif; }
    .sample[data-scope] {
        padding: 12px;
        border: 1px solid var(--line);
        border-radius: var(--radius-card);
        background: var(--card);
        color: var(--line-strong);
    }
    .sample.is-selected[data-scope] { background: var(--accent-pale); border-color: var(--accent); }
    .observatory .signal[data-scope] { background-color: var(--board); }
</style>
<body class="observatory">
<article id="art" class="sample task-card card-hover" data-scope><button>打开任务</button></article>
<button id="plain" class="sample signal card-hover" data-scope>普通卡片</button>
<article id="selected" class="sample file-card card-hover is-selected" data-scope>选中的文件</article>
<button id="pressed" class="sample card-hover" data-scope aria-pressed="true">选中的信号</button>
<button id="disabled" class="sample card-hover" data-scope disabled>禁用卡片</button>
<article id="static" class="sample model-detail-card" data-scope>静态说明</article>`

async function appearance(card) {
    return card.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished))
        const style = getComputedStyle(element)
        return {
            tint: style.getPropertyValue('--card-hover-tint'),
            expectedTint: style.getPropertyValue('--on-surface-hover').trim(),
            border: style.borderColor,
            expectedBorder: style.color,
            background: style.backgroundColor,
            image: style.backgroundImage
        }
    })
}

async function main() {
    const browser = await chromium.launch({
        channel: process.env.COREX_BROWSER_CHANNEL || 'chrome',
        headless: true
    })
    try {
        const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
        await page.route(`${origin}/`, (route) =>
            route.fulfill({ contentType: 'text/html', body: html })
        )
        for (const name of ['main.css', 'card-art.css', 'card-tasks.png', 'card-knowledge.png']) {
            await page.route(`${origin}/${name}`, (route) =>
                route.fulfill({ path: resolve(assets, name) })
            )
        }
        const art = page.locator('#art')
        const plain = page.locator('#plain')
        for (const theme of ['light', 'dark']) {
            await page.goto(origin)
            await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
            for (const card of [art, plain]) {
                await page.mouse.move(790, 590)
                const resting = await appearance(card)
                const bounds = await card.boundingBox()
                await card.hover()
                const hovered = await appearance(card)
                assert.notEqual(hovered.tint, resting.tint)
                assert.equal(hovered.tint, hovered.expectedTint)
                assert.equal(hovered.border, hovered.expectedBorder)
                assert.equal(hovered.background, resting.background)
                assert.notEqual(hovered.image, resting.image)
                assert.deepEqual(await card.boundingBox(), bounds)
                if (card === art) assert.match(hovered.image, /card-tasks\.png/)
            }
            for (const id of ['selected', 'pressed', 'disabled', 'static']) {
                const card = page.locator(`#${id}`)
                const resting = await appearance(card)
                await card.hover()
                assert.deepEqual(await appearance(card), resting)
            }
            await page.keyboard.press('Tab')
            assert.equal(
                await page
                    .getByRole('button', { name: '打开任务' })
                    .evaluate((button) => button.matches(':focus-visible')),
                true
            )
            const focused = await appearance(art)
            assert.equal(focused.tint, focused.expectedTint)
        }
        await page.evaluate(() => (document.documentElement.dataset.motion = 'off'))
        assert.equal(
            await plain.evaluate((element) => getComputedStyle(element).transitionProperty),
            'none'
        )
        await plain.hover()
        const hovered = await appearance(plain)
        assert.equal(hovered.tint, hovered.expectedTint)
        console.log('卡片悬停：双主题、插画、布局、选中态、禁用态、键盘焦点与关闭动效检查通过')
    } finally {
        await browser.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
