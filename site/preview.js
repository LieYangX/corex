const scenes = {
    home: {
        label: '首页',
        alt: 'CoreX 首页：恢复工作现场、最近任务和待办',
        title: '恢复上次的工作现场',
        description: '重新打开任务的文件标签，回到之前的阅读位置；最近任务和待办也在这里。'
    },
    tasks: {
        label: '任务',
        alt: '任务详情：流程节点、任务工作目录、子任务和轨迹时间线',
        title: '知道做到哪一步，也能回退',
        description: '推进或回退流程节点，查看轨迹和子任务，直接打开任务工作目录。'
    },
    knowledge: {
        label: '知识全景',
        alt: '知识全景：知识库搜索、索引与 AI 记忆状态、检索流水线',
        title: '看清资料是怎么被找到的',
        description: '在一个页面搜索知识库、查看索引和记忆状态，并了解检索的每一步。'
    },
    files: {
        label: '文件工作区',
        alt: '文件工作区：左侧目录树、顶部多标签和正在编辑的 Markdown 文件',
        title: '围绕任务管理文件',
        description: '用目录树、多标签和收藏定位文件；在工作区编辑、预览 Markdown 或查看 Git 历史。'
    },
    transfer: {
        label: '局域网传输',
        alt: '传输页面：开启局域网服务、手机扫码接入、双向传输的说明',
        title: '手机和电脑不必经过云盘',
        description: '连接同一 Wi‑Fi，手机扫码即可和电脑互传文件、文字和剪贴板内容。'
    },
    plugins: {
        label: '插件',
        alt: '内置流程插件：创建目录、创建文件、打开目录、目录移动和文件复制',
        title: '让流程接手重复的文件操作',
        description: '把创建目录、写文件或复制文件绑定到流程节点，任务推进时执行。'
    },
    settings: {
        label: '设置',
        alt: '设置页面：左侧分类导航，右侧开机自启和界面动效的开关',
        title: '把工作台调成顺手的样子',
        description: '按需调整界面、编辑器和快捷键，在设置里管理 AI 工具接入与本地模型。'
    },
    about: {
        label: '关于',
        alt: '关于 CoreX：当前应用版本与功能清单',
        title: '核对版本，快速找到功能入口',
        description: '在「关于应用」查看版本与能力总览。这里展示的是 v1.0.2 的桌面界面。'
    }
}

const rail = document.querySelector('.studio-rail')
const tablist = rail.querySelector('[role="tablist"]')
const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'))
const panel = document.querySelector('#scene-panel')
const shot = document.querySelector('#scene-open')
const image = document.querySelector('#scene-image')
const title = document.querySelector('#scene-title')
const description = document.querySelector('#scene-description')
const dialog = document.querySelector('.image-dialog')
const dialogTitle = document.querySelector('#dialog-title')
const dialogImage = document.querySelector('#dialog-image')
const original = document.querySelector('#original-image')
const horizontal = matchMedia('(max-width: 850px)')

function select(tab) {
    const sceneKey = tab.dataset.scene
    const scene = scenes[sceneKey]
    const source = `assets/${sceneKey}.webp`

    for (const choice of tabs) {
        const active = choice === tab
        choice.setAttribute('aria-selected', String(active))
        choice.tabIndex = active ? 0 : -1
    }
    panel.setAttribute('aria-labelledby', tab.id)
    shot.href = source
    shot.setAttribute('aria-label', `放大${scene.label}截图`)
    image.src = source
    image.alt = scene.alt
    title.textContent = scene.title
    description.textContent = scene.description
}

function syncOrientation() {
    tablist.setAttribute('aria-orientation', horizontal.matches ? 'horizontal' : 'vertical')
}

tablist.addEventListener('click', (event) => {
    const tab = event.target.closest('[role="tab"]')
    if (tab) select(tab)
})

tablist.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(event.target)
    if (index === -1) return

    const previous = horizontal.matches ? 'ArrowLeft' : 'ArrowUp'
    const next = horizontal.matches ? 'ArrowRight' : 'ArrowDown'
    let target
    if (event.key === previous) target = tabs[(index + tabs.length - 1) % tabs.length]
    else if (event.key === next) target = tabs[(index + 1) % tabs.length]
    else if (event.key === 'Home') target = tabs[0]
    else if (event.key === 'End') target = tabs[tabs.length - 1]
    else return

    event.preventDefault()
    select(target)
    target.focus()
})

shot.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !dialog.showModal)
        return
    event.preventDefault()
    dialogTitle.textContent = title.textContent
    dialogImage.src = image.src
    dialogImage.alt = image.alt
    original.href = shot.href
    dialog.showModal()
})

dialog.addEventListener('close', () => shot.focus())
panel.setAttribute('role', 'tabpanel')
select(tabs[0])
syncOrientation()
horizontal.addEventListener('change', syncOrientation)
rail.hidden = false
