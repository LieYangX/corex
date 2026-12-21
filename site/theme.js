const themeKey = 'corex-site-theme'
const root = document.documentElement
const themeColor = document.querySelector('meta[name="theme-color"]')

function applyTheme(dark) {
    root.toggleAttribute('data-dark', dark)
    themeColor.content = dark ? '#111111' : '#ffffff'
}

try {
    applyTheme(localStorage.getItem(themeKey) === 'dark')
} catch {
    applyTheme(false)
}

document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.querySelector('.theme-toggle')
    const icon = toggle.querySelector('use')

    function updateToggle() {
        const dark = root.hasAttribute('data-dark')
        const label = dark ? '切换为浅色主题' : '切换为深色主题'
        toggle.setAttribute('aria-label', label)
        toggle.title = label
        icon.setAttribute('href', dark ? '#icon-sun' : '#icon-moon')
    }

    toggle.addEventListener('click', () => {
        const dark = !root.hasAttribute('data-dark')
        applyTheme(dark)
        updateToggle()
        try {
            localStorage.setItem(themeKey, dark ? 'dark' : 'light')
        } catch {
            return
        }
    })

    updateToggle()
    toggle.hidden = false
})
