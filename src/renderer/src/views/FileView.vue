<!--
    文件管理视图
    左侧：文件管理根目录树（懒加载展开 / 收起，宽度可拖拽调整）；
    右侧：多标签文本编辑器（同一时刻可打开多个文本文件，标签切换 / 关闭 / 脏标记，
    Ctrl+S 保存、Ctrl+W 关闭、Ctrl+Tab 切换、右键标签更多操作）；
    Word / PPT / Excel 等二进制文件在编辑器中确认后调用系统默认应用打开。
    所有操作限定在文件管理根目录内（设置页可配置，主进程安全约束）。
-->
<template>
    <div class="file-page" :class="{ 'is-browser-hidden': browserCollapsed }">
        <section ref="panelRef" class="file-panel" aria-label="工作空间">
            <!-- 目录面板收起时整块隐藏，左上角悬浮按钮用于重新打开目录 -->
            <button
                v-if="browserCollapsed"
                class="icon-btn browser-open-btn"
                :title="`打开目录（${shortcutLabel('toggleDirectory')}）`"
                aria-label="打开目录"
                @click="browserCollapsed = false"
            >
                <IconPageLayoutSidebarLeft />
            </button>

            <aside
                v-if="!browserCollapsed"
                class="file-browser"
                aria-label="文件目录"
                :class="{ 'is-resizing': isResizing }"
                :style="{ '--browser-width': `${browserWidth}px` }"
            >
                <div class="browser-head">
                    <button
                        class="icon-btn"
                        :title="`收起目录面板（${shortcutLabel('toggleDirectory')}）`"
                        aria-label="收起目录面板"
                        @click="browserCollapsed = true"
                    >
                        <IconPageLayoutSidebarLeft />
                    </button>
                    <span class="browser-title">目录</span>
                    <div class="browser-toolbar">
                        <button
                            v-if="vcEnabled"
                            class="icon-btn"
                            :title="`提交版本快照（${shortcutLabel('commit')}）`"
                            aria-label="提交版本快照"
                            @click="openCommit"
                        >
                            <IconSourceCommit />
                        </button>
                        <button
                            v-if="vcEnabled"
                            class="icon-btn"
                            :title="`查看版本历史（${shortcutLabel('history')}）`"
                            aria-label="查看版本历史"
                            @click="openHistory"
                        >
                            <IconHistory />
                        </button>
                        <div class="directory-view-toggle" role="group" aria-label="目录视图">
                            <button
                                title="人类目录视图"
                                aria-label="人类目录视图"
                                :aria-pressed="directoryView === 'human'"
                                @click="directoryView = 'human'"
                            >
                                <IconAccountCircle />
                            </button>
                            <button
                                title="AI 目录视图"
                                aria-label="AI 目录视图"
                                :aria-pressed="directoryView === 'ai'"
                                @click="directoryView = 'ai'"
                            >
                                <IconRobot />
                            </button>
                        </div>
                    </div>
                </div>
                <div class="browser-head browser-root" @contextmenu.prevent="openTreeMenu">
                    <span class="browser-path" :title="selectedDirText">{{
                        baseName(selectedDirText) || selectedDirText
                    }}</span>
                    <div class="browser-toolbar">
                        <button
                            class="icon-btn"
                            title="收藏文件"
                            aria-label="收藏文件"
                            aria-haspopup="dialog"
                            @click="favoritesOpen = true"
                        >
                            <IconStar />
                        </button>
                        <button
                            class="icon-btn"
                            title="新建文件"
                            aria-label="新建文件"
                            @click="openCreate(false)"
                        >
                            <IconPlus />
                        </button>
                        <button
                            class="icon-btn"
                            title="新建目录"
                            aria-label="新建目录"
                            @click="openCreate(true)"
                        >
                            <IconFolderPlus />
                        </button>
                        <button
                            class="icon-btn"
                            :title="`刷新目录（${shortcutLabel('refresh')}）`"
                            aria-label="刷新目录"
                            @click="refreshBrowser"
                        >
                            <IconRefresh />
                        </button>
                        <button
                            class="icon-btn collapse-all-btn"
                            title="一键折叠：收起全部目录节点"
                            aria-label="一键折叠目录"
                            :disabled="!hasExpandedNodes"
                            @click="collapseAll"
                        >
                            <IconArrowUpBold />
                        </button>
                        <button
                            class="icon-btn"
                            title="定位当前打开的文件（展开所在目录链并聚焦）"
                            aria-label="定位当前打开的文件"
                            :disabled="!activeFile"
                            @click="locateActiveFile"
                        >
                            <IconCrosshairs />
                        </button>
                        <button
                            v-if="taskWorkspace"
                            class="icon-btn"
                            title="退出任务工作区（恢复全部文件目录）"
                            aria-label="退出任务工作区"
                            @click="leaveTaskWorkspace"
                        >
                            <IconX />
                        </button>
                    </div>
                </div>
                <!-- 目录树区域：包裹列表与框选矩形（矩形以此为定位基准） -->
                <div ref="treeListRef" class="tree-area" @contextmenu.prevent="openTreeMenu">
                    <!-- 目录树列表：TransitionGroup 进场动画（appear 让首次渲染也播放），避免直接闪现；
                         过渡类 tree-* 定制为「新增自左侧滑入、删除向右滑出」（见 file-view/editor.css）；
                         批量刷新 / 逐级定位期间用 .list-suppress 挂起列表动画，避免多轮渲染反复重放动画（抖动） -->
                    <TransitionGroup
                        v-if="visibleNodes.length"
                        :key="treeRootPath"
                        name="tree"
                        tag="ul"
                        class="tree-list"
                        :class="{
                            'is-selecting': bandVisible,
                            'list-suppress': treeRefreshing
                        }"
                        appear
                        @mousedown="onTreeMouseDown"
                        @click="onTreeClick"
                        @dragover.prevent="onTreeDragOver"
                        @drop.prevent="onTreeDrop"
                    >
                        <li
                            v-for="flat in visibleNodes"
                            :key="flat.entry.path"
                            :data-path="flat.entry.path"
                            class="tree-item"
                            :class="{
                                'is-active': !selectionCount && flat.entry.path === activePath,
                                'is-open': isOpen(flat.entry.path),
                                'is-selected': isSelected(flat.entry.path),
                                'is-cut': isCut(flat.entry.path),
                                'is-drag-target': dragTargetPath === flat.entry.path
                            }"
                            :style="{ paddingLeft: `${10 + flat.depth * 16}px` }"
                            :data-tooltip="fileEntryTooltip(flat.entry)"
                            data-tooltip-layout="details"
                            draggable="true"
                            @click="onItemClick(flat, $event)"
                            @contextmenu.prevent.stop="openItemMenu(flat, $event)"
                            @dragstart="onItemDragStart(flat, $event)"
                            @dragover="onItemDragOver(flat, $event)"
                            @drop="onItemDrop(flat, $event)"
                            @dragend="onItemDragEnd"
                        >
                            <span class="tree-twisty" :class="{ 'is-rotated': flat.node.expanded }">
                                <IconChevronRight v-if="flat.entry.is_dir" class="twisty-icon" />
                                <span v-else class="twisty-dot"></span>
                            </span>
                            <IconFolder v-if="flat.entry.is_dir" class="file-icon is-dir" />
                            <IconFileText
                                v-else-if="flat.entry.is_text"
                                class="file-icon is-text"
                            />
                            <IconFile v-else class="file-icon" />
                            <span class="file-name">{{ flat.entry.name }}</span>
                            <span
                                v-if="convertedFrom(flat.entry.path)"
                                class="conv-badge"
                                :title="`由「${convertedFrom(flat.entry.path)?.source_path ?? ''}」转换而来`"
                            >
                                已转换
                            </span>
                            <!-- 转换产物：悬浮显示「打开原始文档」按钮（系统程序打开 .doc/.xlsx 等） -->
                            <button
                                v-if="convertedFrom(flat.entry.path)"
                                class="icon-btn tiny conv-open-btn"
                                :title="`用系统程序打开原始文档「${baseName(convertedFrom(flat.entry.path)?.source_path ?? '')}」`"
                                aria-label="打开原始文档"
                                @click.stop="openSourceDoc(flat.entry.path)"
                            >
                                <IconOpenInNew />
                            </button>
                            <span
                                v-if="flat.owner"
                                class="task-owner-chip"
                                :title="`任务「${flat.owner.task_title}」（#${flat.owner.task_id}），点击查看详情`"
                                @click.stop="openTaskDetail(flat.owner.task_id)"
                            >
                                <IconClipboardList class="task-owner-icon" />
                                <span class="task-owner-name">{{ flat.owner.task_title }}</span>
                            </span>
                            <!-- 任务目录的祖先目录：显示其下任务数量标记（不可点击，悬浮显示任务列表） -->
                            <span
                                v-else-if="taskCountUnder(flat.entry.path)"
                                class="task-owner-chip is-count"
                                :title="taskCountTip(flat.entry.path)"
                            >
                                <IconClipboardList class="task-owner-icon" />
                                <span class="task-owner-name">{{
                                    taskCountLabel(flat.entry.path)
                                }}</span>
                            </span>
                            <span
                                v-if="flat.node.loading"
                                class="tree-spinner"
                                title="加载中"
                            ></span>
                            <span v-if="!flat.entry.is_dir" class="file-size">{{
                                formatSize(flat.entry.size)
                            }}</span>
                        </li>
                    </TransitionGroup>
                    <EmptyState v-else-if="treeRootPath" title="空目录" sub="根目录下没有文件。" />
                    <!-- 鼠标拖拽框选矩形（选中多个条目用，拖拽中展示） -->
                    <div
                        v-if="bandVisible"
                        class="select-band"
                        :style="bandStyle ?? undefined"
                    ></div>
                </div>
            </aside>

            <!-- 目录宽度拖拽手柄：绝对悬浮于两面板间隙上，不撑开间距 -->
            <div
                v-if="!browserCollapsed"
                class="browser-resizer"
                :class="{ 'is-dragging': isResizing }"
                :style="{ left: `${browserWidth}px` }"
                title="拖拽调整目录宽度"
                @mousedown.prevent="startResize"
            ></div>

            <!-- 右侧：多标签编辑区（窗格树：单窗格 / 拖动标签拆分出多窗格） -->
            <section class="file-viewer" :class="{ 'is-split': panes.panes.value.length > 1 }">
                <EditorPaneTree :node="editorLayout" />
            </section>
        </section>

        <footer class="workspace-status">
            <div class="workspace-breadcrumbs" :title="workspacePath" aria-label="当前路径">
                <template v-for="(part, index) in workspacePathParts" :key="index">
                    <IconChevronRight v-if="index" aria-hidden="true" />
                    <button
                        v-if="part.path"
                        class="breadcrumb-part"
                        @click.stop="openBreadcrumb(part.path, $event)"
                    >
                        {{ part.label }}
                    </button>
                    <span v-else>{{ part.label }}</span>
                </template>
            </div>
            <div
                v-if="breadcrumbMenu"
                ref="breadcrumbMenuRef"
                class="popover-panel breadcrumb-menu"
                :class="{
                    'is-genie-surface': breadcrumbGenieSurface,
                    'is-closing': !breadcrumbOpen
                }"
                :style="{ left: `${breadcrumbMenu.left}px`, bottom: `${breadcrumbMenu.bottom}px` }"
                @click.stop
            >
                <div v-if="!breadcrumbEntries.length" class="breadcrumb-message">空目录</div>
                <button
                    v-for="entry in breadcrumbEntries"
                    :key="entry.path"
                    class="breadcrumb-entry"
                    @click="selectBreadcrumbEntry(entry)"
                >
                    <IconFolder v-if="entry.is_dir" />
                    <IconFileText v-else-if="entry.is_text" />
                    <IconFile v-else />
                    <span>{{ entry.name }}</span>
                    <IconChevronRight v-if="entry.is_dir" class="breadcrumb-entry-arrow" />
                </button>
            </div>
            <div ref="statusTarget" class="workspace-editor-status"></div>
        </footer>

        <!-- 关闭未保存标签确认弹窗 -->
        <Modal v-if="closeConfirm" :title="closeConfirm.title" @close="closeConfirm = null">
            <p class="confirm-text">{{ closeConfirm.message }}</p>
            <template #footer>
                <button class="btn ghost" @click="closeConfirm = null">取消</button>
                <button
                    v-if="closeConfirm.type === 'one'"
                    class="btn primary"
                    @click="confirmSaveAndClose"
                >
                    保存并关闭
                </button>
                <button class="btn danger" @click="confirmDiscard">放弃修改</button>
            </template>
        </Modal>

        <!-- 同一文件在磁盘与编辑器两侧修改时，等待用户明确处理。 -->
        <Modal
            v-if="diskConflict"
            title="文件已在外部修改"
            @close="!resolvingConflict && (diskConflict = null)"
        >
            <p class="confirm-text">
                「{{ diskConflict.file.name }}」的磁盘内容已变化，本地编辑已保留，自动保存已暂停。
                重新读取会放弃本地编辑，覆盖保存会替换磁盘内容。
            </p>
            <template #footer>
                <button
                    class="btn ghost"
                    :disabled="resolvingConflict"
                    @click="diskConflict = null"
                >
                    暂不处理
                </button>
                <button
                    class="btn ghost"
                    :disabled="resolvingConflict"
                    @click="resolveDiskConflict(false)"
                >
                    重新读取
                </button>
                <button
                    class="btn danger"
                    :disabled="resolvingConflict"
                    @click="resolveDiskConflict(true)"
                >
                    {{ resolvingConflict ? '处理中…' : '覆盖保存' }}
                </button>
            </template>
        </Modal>

        <!-- 标签右键菜单 -->
        <div
            v-if="tabMenu"
            class="ctx-menu"
            :style="{ left: `${tabMenu.x}px`, top: `${tabMenu.y}px` }"
            @click.stop
        >
            <button class="ctx-menu-item" @click="menuSplitRight">
                <IconViewSplitVertical />
                向右拆分
            </button>
            <button class="ctx-menu-item" @click="menuSplitDown">
                <IconViewSplitHorizontal />
                向下拆分
            </button>
            <button
                v-if="openFiles.some((file) => file.path === tabMenu?.path && !file.temp)"
                class="ctx-menu-item"
                @click="menuOpenTabWithSystem"
            >
                <IconOpenInNew />
                用系统应用打开
            </button>
            <button class="ctx-menu-item" @click="menuCloseOne">
                <IconX />
                关闭
            </button>
            <button class="ctx-menu-item" @click="menuCloseOthers">关闭其他</button>
            <button class="ctx-menu-item" @click="menuCloseAll">关闭全部</button>
        </div>

        <!-- 文件 / 目录右键菜单 -->
        <div
            v-else-if="itemMenu"
            ref="itemMenuRef"
            class="ctx-menu file-item-menu"
            :style="{ left: `${itemMenu.x}px`, top: `${itemMenu.y}px` }"
            @click.stop
        >
            <button v-if="menuTask" class="ctx-menu-item" @click="menuFocusTask">
                <IconCrosshairs />
                专注任务
            </button>
            <button v-if="!itemMenu.entry.is_dir" class="ctx-menu-item" @click="menuOpenWithSystem">
                <IconOpenInNew />
                用系统应用打开
            </button>
            <button class="ctx-menu-item" @click="menuReveal">
                <IconFolder />
                在文件管理器打开
            </button>
            <button v-if="!itemMenu.entry.is_dir" class="ctx-menu-item" @click="menuToggleFavorite">
                <IconStar />
                {{ favoritePaths.includes(itemMenu.entry.path) ? '取消收藏' : '收藏' }}
            </button>
            <div class="ctx-menu-sep"></div>
            <template v-if="itemMenu.entry.is_dir">
                <button class="ctx-menu-item" @click="menuCreate(false)">
                    <IconPlus />
                    新建文件
                </button>
                <button class="ctx-menu-item" @click="menuCreate(true)">
                    <IconFolderPlus />
                    新建目录
                </button>
                <button class="ctx-menu-item" @click="menuPaste">
                    <IconContentPaste />
                    粘贴
                </button>
                <div class="ctx-menu-sep"></div>
            </template>
            <button class="ctx-menu-item" @click="menuCopyToClipboard">
                <IconContentCopy />
                复制
            </button>
            <button class="ctx-menu-item" @click="menuCut">
                <IconContentCut />
                剪切
            </button>
            <button class="ctx-menu-item" @click="menuCopyText('path')">
                <IconLink />
                复制绝对路径
            </button>
            <button class="ctx-menu-item" @click="menuCopyText('name')">
                <IconContentCopy />
                {{ itemMenu.entry.is_dir ? '复制目录名' : '复制文件名' }}
            </button>
            <button
                v-if="itemMenu.entry.is_text"
                class="ctx-menu-item"
                @click="menuCopyText('prompt')"
            >
                <IconFileText />
                复制为提示词
            </button>
            <button
                v-if="
                    !itemMenu.entry.is_dir &&
                    /\.md$/i.test(itemMenu.entry.name) &&
                    itemMenu.paths.length === 1
                "
                class="ctx-menu-item"
                @click="menuShareMarkdown"
            >
                <IconShare />
                分享文件
            </button>
            <button class="ctx-menu-item" @click="menuRename">
                <IconPencil />
                重命名
            </button>
            <button class="ctx-menu-item is-danger" @click="menuDelete">
                <IconTrash />
                移到回收站
            </button>
        </div>

        <!-- 目录树空白处右键菜单（新建 / 粘贴到选中目录或根目录） -->
        <div
            v-else-if="treeMenu"
            class="ctx-menu"
            :style="{ left: `${treeMenu.x}px`, top: `${treeMenu.y}px` }"
            @click.stop
        >
            <button class="ctx-menu-item" @click="menuRevealDirectory">
                <IconFolder />
                在文件管理器打开
            </button>
            <div class="ctx-menu-sep"></div>
            <button class="ctx-menu-item" @click="menuCreateFromTree(false)">
                <IconPlus />
                新建文件
            </button>
            <button class="ctx-menu-item" @click="menuCreateFromTree(true)">
                <IconFolderPlus />
                新建目录
            </button>
            <div class="ctx-menu-sep"></div>
            <button class="ctx-menu-item" @click="menuPasteToTree">
                <IconContentPaste />
                粘贴
            </button>
        </div>

        <Modal v-if="favoritesOpen" title="收藏文件" @close="favoritesOpen = false">
            <p v-if="!favoritePaths.length" class="confirm-text">
                还没有收藏的文件。可右键点击文件并选择「收藏」。
            </p>
            <ul v-else class="favorite-list">
                <li v-for="path in favoritePaths" :key="path" class="favorite-row">
                    <button
                        class="favorite-file card-hover"
                        :title="path"
                        @click="openFavorite(path)"
                    >
                        <IconFile />
                        <span class="favorite-label">
                            <span class="favorite-name">{{ baseName(path) }}</span>
                            <span class="favorite-path">{{ path }}</span>
                        </span>
                    </button>
                    <button
                        class="btn tiny ghost"
                        :aria-label="`取消收藏 ${baseName(path)}`"
                        @click="favorites.toggle(path)"
                    >
                        取消收藏
                    </button>
                </li>
            </ul>
        </Modal>

        <!-- 重命名弹窗 -->
        <Modal v-if="renaming" title="重命名" @close="renaming = null">
            <form id="rename-form" class="create-form" @submit.prevent="submitRename">
                <label class="form-label" for="rename-name">新名称</label>
                <input
                    id="rename-name"
                    v-model="renameName"
                    class="field"
                    maxlength="200"
                    placeholder="输入新名称（含扩展名）"
                    autofocus
                />
            </form>
            <template #footer>
                <button class="btn ghost" @click="renaming = null">取消</button>
                <button class="btn primary" type="submit" form="rename-form">确定</button>
            </template>
        </Modal>

        <!-- 新建文件 / 目录弹窗 -->
        <Modal
            v-if="creating"
            :title="creating.isDir ? '新建目录' : '新建文件'"
            @close="creating = null"
        >
            <form id="create-form" class="create-form" @submit.prevent="submitCreate">
                <label class="form-label" for="create-name">
                    {{ creating.isDir ? '目录名称' : '文件名称' }}
                </label>
                <input
                    id="create-name"
                    v-model="createName"
                    class="field"
                    maxlength="200"
                    :placeholder="creating.isDir ? '输入目录名称' : '输入文件名称（含扩展名）'"
                    autofocus
                />
                <p class="create-hint">创建位置：{{ selectedDirText }}</p>
            </form>
            <template #footer>
                <button class="btn ghost" @click="creating = null">取消</button>
                <button class="btn primary" type="submit" form="create-form">确定</button>
            </template>
        </Modal>

        <!-- 删除确认弹窗（支持多选批量删除） -->
        <Modal v-if="deleting" title="移到回收站" @close="deleting = null">
            <p class="confirm-text">{{ deleteMessage }}</p>
            <p class="confirm-text">移入后可从系统回收站恢复。</p>
            <p v-if="dirtyDeleteTabs.length" class="confirm-text warn-text">
                「{{ dirtyDeleteTabs.join('、') }}」有未保存的修改。回收站只能恢复磁盘上的版本。
            </p>
            <template #footer>
                <button class="btn ghost" @click="deleting = null">取消</button>
                <button class="btn danger" @click="confirmDelete">移到回收站</button>
            </template>
        </Modal>

        <!-- 批量重命名弹窗（加前缀 / 序号重命名，保留扩展名） -->
        <Modal v-if="batchRename" title="批量重命名" @close="batchRename = null">
            <div class="create-form">
                <label class="form-label" for="batch-rename-mode">重命名方式</label>
                <AppSelect
                    id="batch-rename-mode"
                    :model-value="batchRenameMode"
                    :options="[
                        { label: '添加前缀（如 副本_）', value: 'prefix' },
                        { label: '序号重命名（如 文档1）', value: 'sequence' }
                    ]"
                    @update:model-value="
                        (v: string | number) => (batchRenameMode = v as 'prefix' | 'sequence')
                    "
                />
                <label
                    class="form-label"
                    :for="batchRenameMode === 'prefix' ? 'batch-rename-arg' : 'batch-rename-base'"
                >
                    {{ batchRenameMode === 'prefix' ? '前缀文本' : '基础名称' }}
                </label>
                <input
                    :id="batchRenameMode === 'prefix' ? 'batch-rename-arg' : 'batch-rename-base'"
                    v-model="batchRenameArg"
                    class="field"
                    maxlength="100"
                    :placeholder="batchRenameMode === 'prefix' ? '如 副本_' : '如 文档'"
                    autofocus
                />
                <label
                    v-if="batchRenameMode === 'sequence'"
                    class="form-label"
                    for="batch-rename-start"
                >
                    起始序号
                </label>
                <input
                    v-if="batchRenameMode === 'sequence'"
                    id="batch-rename-start"
                    v-model.number="batchRenameStart"
                    class="field"
                    type="number"
                    min="1"
                    max="9999"
                />
                <p class="create-hint">
                    将重命名 {{ batchRename?.paths.length }} 个条目，保持扩展名不变。
                </p>
            </div>
            <div v-if="batchRenamePreview.length" class="rename-preview">
                <div
                    v-for="item in batchRenamePreview"
                    :key="item.from"
                    class="rename-preview-item"
                >
                    <span class="rp-from">{{ item.from }}</span>
                    <IconArrowRight class="rp-arrow" />
                    <span class="rp-to">{{ item.to }}</span>
                </div>
            </div>
            <template #footer>
                <button class="btn ghost" @click="batchRename = null">取消</button>
                <button
                    class="btn primary"
                    :disabled="!batchRenameArg.trim()"
                    @click="submitBatchRename"
                >
                    确定
                </button>
            </template>
        </Modal>

        <!-- 同名冲突选择弹窗（移动 / 粘贴 / 复制前预检，一次选择作用于全部冲突条目） -->
        <Modal
            v-if="conflictDialog"
            :title="`${conflictDialog.action}时同名冲突`"
            @close="conflictDialog.resolve('cancel')"
        >
            <p class="confirm-text">
                {{ conflictDialog.conflicts.length }} 个条目与目标目录中的同名条目冲突：
            </p>
            <ul class="conflict-list">
                <li
                    v-for="item in conflictDialog.conflicts.slice(0, 8)"
                    :key="item.path"
                    class="conflict-item"
                    :title="item.path"
                >
                    <IconFile v-if="!item.isDir" class="conflict-icon" />
                    <IconFolder v-else class="conflict-icon" />
                    <span class="conflict-name">{{ item.name }}</span>
                </li>
            </ul>
            <p v-if="conflictDialog.conflicts.length > 8" class="search-hint">
                还有 {{ conflictDialog.conflicts.length - 8 }} 个冲突条目未列出。
            </p>
            <template #footer>
                <button class="btn ghost" @click="conflictDialog.resolve('cancel')">取消</button>
                <button class="btn ghost" @click="conflictDialog.resolve('skip')">跳过</button>
                <button class="btn ghost" @click="conflictDialog.resolve('rename')">
                    保留两者
                </button>
                <button class="btn danger" @click="conflictDialog.resolve('overwrite')">
                    替换
                </button>
            </template>
        </Modal>

        <!-- 提交版本弹窗 -->
        <Modal v-if="commitOpen" title="提交版本" @close="closeCommit">
            <form id="git-commit-form" class="create-form" @submit.prevent="submitCommit">
                <label class="form-label" for="commit-message">提交说明</label>
                <input
                    id="commit-message"
                    v-model="commitMessage"
                    class="field"
                    maxlength="200"
                    placeholder="简要描述本次更改"
                    autofocus
                />
                <p class="create-hint">将提交文件根目录内的全部更改（{{ changeCount }} 项）。</p>
            </form>
            <div v-if="vcStatus?.changes.length" class="change-list">
                <div v-for="line in vcStatus.changes" :key="line" class="change-item" :title="line">
                    <span class="change-status">{{ line.slice(0, 2).trim() }}</span>
                    <span class="change-path">{{ changePath(line) }}</span>
                </div>
            </div>
            <template #footer>
                <button class="btn ghost" @click="closeCommit">取消</button>
                <button
                    class="btn primary"
                    type="submit"
                    form="git-commit-form"
                    :disabled="committing || !commitMessage.trim() || changeCount === 0"
                >
                    {{ committing ? '提交中…' : '提交' }}
                </button>
            </template>
        </Modal>

        <!-- 版本历史弹窗 -->
        <Modal v-if="historyOpen" title="版本历史" @close="historyOpen = false">
            <p v-if="versionsLoading" class="search-hint">正在读取版本历史…</p>
            <p v-else-if="!versions.length" class="search-hint">
                暂无版本记录，提交第一个版本后即可回退。
            </p>
            <ul v-else class="version-list">
                <li v-for="version in versions" :key="version.hash" class="version-item">
                    <div class="version-main">
                        <span class="version-subject">{{ version.subject }}</span>
                        <span class="version-meta">
                            <span class="version-hash">{{ version.shortHash }}</span>
                            <span>{{ formatDateTime(version.timestamp) }}</span>
                            <span v-if="version.isHead" class="badge">当前</span>
                        </span>
                    </div>
                    <button
                        class="btn tiny ghost"
                        :disabled="version.isHead || rollingBack"
                        title="回退到该版本"
                        @click="rollbackTarget = version"
                    >
                        <IconUndoVariant />
                        回退
                    </button>
                </li>
            </ul>
        </Modal>

        <!-- 回退版本确认弹窗 -->
        <Modal v-if="rollbackTarget" title="回退版本" @close="rollbackTarget = null">
            <p class="confirm-text">
                确定回退到「{{ rollbackTarget.subject }}」（{{ rollbackTarget.shortHash }}）？
            </p>
            <p class="confirm-text warn-text">
                工作区内容与该版本之后的全部提交将被重置，且不可撤销。建议先提交当前更改再回退。
            </p>
            <template #footer>
                <button class="btn ghost" @click="rollbackTarget = null">取消</button>
                <button class="btn danger" :disabled="rollingBack" @click="doRollback">
                    {{ rollingBack ? '回退中…' : '确认回退' }}
                </button>
            </template>
        </Modal>
    </div>
</template>
<script setup lang="ts">
/**
 * 文件管理视图（编排层）
 *
 * 左侧：目录树（懒加载展开 / 收起，宽度可拖拽调整）；
 * 右侧：多标签文本编辑器（同一时刻可打开多个文本文件，标签切换 / 关闭 / 脏标记，
 * Ctrl+S 保存、Ctrl+W 关闭、Ctrl+Tab 切换、右键标签更多操作）；
 * Word / PPT / Excel 等二进制文件在编辑器中确认后调用系统默认应用打开。
 * 所有操作限定在文件管理根目录内（设置页可配置，主进程安全约束）。
 *
 * 业务逻辑拆分为 file-view/ 下的组合式函数：
 * useFileBrowser（目录树与布局）、useFileTabs（多标签编辑）、
 * useMarkdownPreview（Markdown 预览）、useFileGit（版本控制）。
 * 文件搜索弹窗为全局组件（components/FileSearchModal.vue），任意页签可用。
 * 本文件仅保留跨模块编排：实例化组合式函数、全局快捷键 / 生命周期 /
 * 路由定位、新建重命名删除操作、编辑器搜索栏协调。
 */
import {
    computed,
    nextTick,
    onActivated,
    onDeactivated,
    onMounted,
    onUnmounted,
    ref,
    watch
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { GenieInstance } from 'genie-web'
import {
    createGenieSurface,
    destroyGenieSurface,
    genieSurfaceEnabled,
    hideGenieSurface
} from '../utils/genie-surface'
import type { ConflictMode, FileConflictInfo, FileEntry } from '@shared/types'
import {
    IconAccountCircle,
    IconArrowRight,
    IconArrowUpBold,
    IconChevronRight,
    IconClipboardList,
    IconContentCopy,
    IconContentCut,
    IconContentPaste,
    IconCrosshairs,
    IconFile,
    IconFileText,
    IconFolder,
    IconFolderPlus,
    IconHistory,
    IconLink,
    IconOpenInNew,
    IconPageLayoutSidebarLeft,
    IconPencil,
    IconPlus,
    IconRefresh,
    IconRobot,
    IconShare,
    IconSourceCommit,
    IconStar,
    IconTrash,
    IconUndoVariant,
    IconViewSplitHorizontal,
    IconViewSplitVertical,
    IconX
} from '../components/icons'
import EmptyState from '../components/EmptyState.vue'
import Modal from '../components/Modal.vue'
import AppSelect from '../components/AppSelect.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { showToast } from '../components/toast'
import { searchableWorkspaceTabs } from '../components/search-modal'
import {
    baseName,
    extname,
    fileEntryTooltip,
    formatSize,
    joinPath,
    parentDir
} from '../utils/file-util'
import { corexFileUrl } from '../utils/markdown'
import { shortcutAction, shortcutLabel, shortcuts } from '../utils/shortcuts'
import type {
    FlatNode,
    OpenFile,
    PaneEdge,
    SerializedNode,
    SplitEdge,
    TreeNode
} from './file-view/types'
import { useFileBrowser } from './file-view/useFileBrowser'
import { isVisibleInDirectoryView } from './file-view/directory-view'
import { useFileTabs } from './file-view/useFileTabs'
import { useMarkdownPreview } from './file-view/useMarkdownPreview'
import { workspaceTitlebar } from './file-view/workspace-titlebar'
import type { MarkdownPreviewApi } from './file-view/useMarkdownPreview'
import { useEditorPanes } from './file-view/useEditorPanes'
import { providePaneContext } from './file-view/pane-context'
import { useFileGit } from './file-view/useFileGit'
import { useFileSelection } from './file-view/useFileSelection'
import { useFileHistory } from './file-view/useFileHistory'
import { useFileFavorites } from './file-view/useFileFavorites'
import EditorPaneTree from '../components/editor/EditorPaneTree.vue'
import {
    enterTaskWorkspace,
    findTaskWorkspace,
    isWithinDirectory,
    leaveTaskWorkspace,
    saveTaskWorkspace,
    taskWorkspace,
    type TaskWorkspaceContext
} from '../utils/task-workspace'

/** 实例化各组合式函数（编排层唯一装配点） */
const browser = useFileBrowser()
/** 编辑器窗格（拆分 / 合并 / 跨窗格移动 / 分隔条尺寸 / 拖拽状态） */
const panes = useEditorPanes()
/** 布局树根（模板绑定用；script setup 顶层 Ref 在模板中自动解包） */
const editorLayout = panes.layout
/** 当前编辑窗格的状态放在整个工作空间底部。 @author xiangwei */
const statusTarget = ref<HTMLElement | null>(null)
let mdPreview: MarkdownPreviewApi | null = null
const tabs = useFileTabs(
    browser,
    () => mdPreview!,
    () => panes
)
const md = useMarkdownPreview(tabs)
mdPreview = md
const git = useFileGit(browser, tabs)
const favorites = useFileFavorites()
const { paths: favoritePaths } = favorites
const favoritesOpen = ref(false)

// ---------- 目录树与布局 ----------
const {
    dataRoot,
    rootNode,
    treeRootPath,
    globalSelectedDir,
    selectedDir,
    selectedDirText,
    browserCollapsed,
    browserWidth,
    isResizing,
    treeRefreshing,
    panelRef,
    directoryView,
    hasExpandedNodes,
    visibleNodes,
    convertedFrom,
    collapseAll,
    initTree,
    setDataRoot,
    refreshTree,
    toggleNode,
    loadChildren,
    ensureNodeLoaded,
    revealInTree,
    openInExplorer,
    openTaskDetail,
    taskCountUnder,
    updateBrowserMaxWidth,
    startResize,
    loadTaskWorkdirs,
    loadConvertLinks
} = browser

// ---------- 多标签编辑 ----------
const {
    openFiles,
    activePath,
    activeFile,
    closeConfirm,
    diskConflict,
    resolvingConflict,
    resolveDiskConflict,
    tabMenu,
    findInputRef,
    editorSearchOpen,
    editorFindText,
    editorReplaceText,
    editorMatchInfo,
    editorReplaceOpen,
    setEditorRef,
    restoreScrollPosition,
    isOpen,
    isDirty,
    openEntry,
    openTab,
    createTempTab,
    saveActive,
    autoSaveAll,
    doClose,
    requestClose,
    confirmDiscard,
    confirmSaveAndClose,
    openTabMenu,
    menuCloseOne,
    menuCloseOthers,
    menuCloseAll,
    closeTabsUnder,
    cycleTab,
    openWithSystem,
    currentEditor
} = tabs

/** 同步打开的标签、目录和收藏路径（包括改名或移动目录下的文件）。 */
function syncPathsAfterRename(from: string, to: string): void {
    tabs.syncPathsAfterRename(from, to)
    favorites.remap(from, to)
}

/** 路径栏按当前树根显示相对层级，范围外的文件保留绝对路径。 @author xiangwei */
const workspacePath = computed(() =>
    activeFile.value?.temp ? activeFile.value.name : activePath.value || selectedDirText.value
)
const workspacePathParts = computed(() => {
    const path = workspacePath.value
    const root = treeRootPath.value
    if (!root || (path !== root && !isWithinDirectory(path, root)))
        return [{ label: path, path: '' }]
    const parts = path
        .slice(root.length)
        .split(/[\\/]+/)
        .filter(Boolean)
    let current = root
    return [
        { label: baseName(root) || root, path: root },
        ...parts.map((label) => {
            current = joinPath(current, label)
            return { label, path: current }
        })
    ]
})

const breadcrumbMenu = ref<{ left: number; bottom: number } | null>(null)
const breadcrumbMenuRef = ref<HTMLElement | null>(null)
const breadcrumbOpen = ref(false)
const breadcrumbGenieSurface = ref(false)
let breadcrumbGenie: GenieInstance | null = null
let breadcrumbShow: Promise<void> | null = null
let breadcrumbClose: Promise<void> | null = null
let breadcrumbVersion = 0
let breadcrumbTarget = ''
const breadcrumbEntries = ref<FileEntry[]>([])
let breadcrumbRequest = 0

/** 目录读取成功后才替换菜单内容，避免闪现加载或空目录占位。 */
async function loadBreadcrumbDirectory(path: string): Promise<boolean> {
    const request = ++breadcrumbRequest
    const entries = await callApi(() => desktopApi.file.list(path), '加载目录失败')
    if (request !== breadcrumbRequest || !entries) return false
    breadcrumbEntries.value = entries
        .slice()
        .sort((a, b) => (a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1))
    return true
}

function closeBreadcrumb(): Promise<void> {
    breadcrumbVersion++
    breadcrumbRequest++
    breadcrumbTarget = ''
    breadcrumbOpen.value = false
    if (breadcrumbClose) return breadcrumbClose
    const instance = breadcrumbGenie
    if (!instance) {
        breadcrumbMenu.value = null
        return Promise.resolve()
    }
    breadcrumbClose = (async () => {
        try {
            if (breadcrumbShow) await breadcrumbShow
            await hideGenieSurface(instance)
        } catch (error) {
            console.warn('路径菜单动效收回失败', error)
        } finally {
            destroyGenieSurface(instance)
            if (breadcrumbGenie === instance) breadcrumbGenie = null
            breadcrumbMenu.value = null
            breadcrumbGenieSurface.value = false
            breadcrumbClose = null
        }
    })()
    return breadcrumbClose
}

async function openBreadcrumb(path: string, event: MouseEvent): Promise<void> {
    if (breadcrumbTarget === path) {
        void closeBreadcrumb()
        return
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const closing = closeBreadcrumb()
    breadcrumbTarget = path
    const version = breadcrumbVersion
    await closing
    if (version !== breadcrumbVersion) return
    const directory = path === treeRootPath.value ? path : parentDir(path)
    const loaded = await loadBreadcrumbDirectory(directory)
    if (version !== breadcrumbVersion) return
    if (!loaded) {
        breadcrumbTarget = ''
        return
    }
    breadcrumbMenu.value = {
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 258)),
        bottom: window.innerHeight - rect.top + 4
    }
    breadcrumbOpen.value = true
    breadcrumbGenieSurface.value = genieSurfaceEnabled()
    await nextTick()
    if (version !== breadcrumbVersion || !breadcrumbMenuRef.value || !breadcrumbGenieSurface.value)
        return
    const instance = createGenieSurface({
        target: breadcrumbMenuRef.value,
        origin: rect,
        direction: 'auto'
    })
    if (!instance) {
        breadcrumbGenieSurface.value = false
        return
    }
    breadcrumbGenie = instance
    breadcrumbShow = instance.show()
    try {
        await breadcrumbShow
    } catch (error) {
        console.warn('路径菜单动效展开失败', error)
        if (breadcrumbGenie === instance && breadcrumbOpen.value) {
            destroyGenieSurface(instance)
            breadcrumbGenie = null
            breadcrumbGenieSurface.value = false
        }
    } finally {
        breadcrumbShow = null
    }
}

async function selectBreadcrumbEntry(entry: FileEntry): Promise<void> {
    if (entry.is_dir) {
        if (await loadBreadcrumbDirectory(entry.path)) void revealInTree(entry.path)
    } else {
        closeBreadcrumb()
        await openEntry(entry)
    }
}

// ---------- Markdown 预览 ----------
const {
    setMarkdownRef,
    isPreviewActive,
    canPreview,
    onContentChanged,
    clearMarkdownSearch,
    markdownSearchIn,
    markdownSearchGo,
    getPreviewSelection,
    onMarkdownClick,
    markdownBodyOf,
    blockSource,
    replaceBlock
} = md

// ---------- 版本控制与自动保存设置 ----------
const {
    vcEnabled,
    autoSaveEnabled,
    wrapFileTabs,
    vcStatus,
    commitOpen,
    commitMessage,
    committing,
    historyOpen,
    versions,
    versionsLoading,
    rollbackTarget,
    rollingBack,
    changeCount,
    changePath,
    formatDateTime,
    loadVcStatus,
    openCommit,
    closeCommit,
    submitCommit,
    openHistory,
    doRollback
} = git

/** 目录树列表元素（多选框选矩形定位用） */
const treeListRef = ref<HTMLElement | null>(null)
/** 目录树多选逻辑（Ctrl/Shift 点击、鼠标框选，供复制等批量操作） */
const {
    selectedPaths,
    selectionCount,
    isSelected,
    bandVisible,
    bandStyle,
    onItemSelect,
    onTreeMouseDown,
    onTreeClick,
    resolveMenuPaths,
    setSelection,
    focusOn: focusFileSelection,
    moveFocus,
    clearSelection: clearFileSelection,
    cancel: cancelFileSelection
} = useFileSelection(treeListRef, () => visibleNodes.value)

watch(directoryView, clearFileSelection)

/** 文件操作撤销 / 重做历史（移动 / 重命名 / 新建 / 粘贴可撤销，删除永久不可撤销） */
const history = useFileHistory()

/** 路由实例（接收 ?dir= / ?file= 定位请求） */
const route = useRoute()
const router = useRouter()
/** 工作台初始化与任务现场恢复状态 */
const workspaceReady = ref(false)
const routeTargetsReady = ref(false)
const coldRestoredTabs = new Set<string>()
let workspaceActive = false
/** 激活请求代次，防止离页后的慢请求重新挂载监听。 */
let activationVersion = 0
let restoringWorkspace = 0
let processedWorkspace = 0
let workspaceTimer: ReturnType<typeof setTimeout> | null = null
/** 文件 / 目录条目右键菜单（paths 为复制操作作用的路径列表，多选时为全部选中） */
const itemMenu = ref<{ entry: FileEntry; paths: string[]; x: number; y: number } | null>(null)
const itemMenuRef = ref<HTMLElement | null>(null)
const menuTask = computed(() => {
    const entry = itemMenu.value?.entry
    return entry?.is_dir ? browser.ownerOf(entry.path) : null
})
/** 目录树空白处右键菜单（非空时展示，新建 / 粘贴到选中目录或根目录） */
const treeMenu = ref<{ x: number; y: number } | null>(null)
/** 内部拖拽移动的源条目路径列表（dragstart 记录，多选拖拽时为全部选中，drop 时消费） */
let dragSourcePaths: string[] | null = null
/** 当前拖拽悬停的目录路径（高亮移动目标目录，非空时展示高亮） */
const dragTargetPath = ref<string | null>(null)
/** 剪切（待移动）的路径集合（Ctrl+X / 菜单标记，Ctrl+V 时移动到选中目录，条目淡化显示） */
const cutPaths = ref<Set<string>>(new Set())

/**
 * 判断路径是否处于剪切待移动态（模板淡化显示用）
 *
 * @param path 条目绝对路径
 * @returns 是否已标记剪切
 */
function isCut(path: string): boolean {
    return cutPaths.value.has(path)
}

/**
 * 祖先目录任务数量标记的显示文案（如「3 个任务」）
 *
 * @param path 目录绝对路径
 * @returns 数量文案（非任务祖先时空串）
 */
function taskCountLabel(path: string): string {
    const info = taskCountUnder(path)
    return info ? `${info.count} 个任务` : ''
}

/**
 * 祖先目录任务数量标记的悬浮提示（列出其下任务标题）
 *
 * @param path 目录绝对路径
 * @returns 提示文案（非任务祖先时空串）
 */
function taskCountTip(path: string): string {
    const info = taskCountUnder(path)
    return info ? `包含 ${info.count} 个任务：${info.titles.join('、')}` : ''
}
/** 重命名弹窗目标（非空时展示） */
const renaming = ref<FileEntry | null>(null)
/** 重命名输入的新名称 */
const renameName = ref('')
/** 删除确认弹窗目标（entries 支持多选批量删除，非空时展示） */
const deleting = ref<{ entries: FileEntry[] } | null>(null)
/** 批量重命名弹窗目标（paths 为选中条目，非空时展示） */
const batchRename = ref<{ paths: string[] } | null>(null)
/** 批量重命名模式：添加前缀 / 序号重命名 */
const batchRenameMode = ref<'prefix' | 'sequence'>('prefix')
/** 批量重命名参数（前缀文本 / 序号基础名） */
const batchRenameArg = ref('')
/** 序号重命名起始序号 */
const batchRenameStart = ref(1)
/** 同名冲突选择弹窗（移动 / 粘贴 / 复制前预检，弹窗选择处理方式后执行） */
const conflictDialog = ref<{
    action: '移动' | '粘贴'
    conflicts: FileConflictInfo[]
    resolve: (mode: ConflictMode | 'cancel') => void
} | null>(null)
/** 新建弹窗状态（isDir 区分新建目录 / 新建文件） */
const creating = ref<{ isDir: boolean } | null>(null)
/** 新建输入的名称 */
const createName = ref('')
/** 容器尺寸观察器（窗口缩放时同步目录面板宽度上限） */
let panelObserver: ResizeObserver | null = null
/** 编辑器查找关键字输入防抖定时器 */
let editorSearchTimer: ReturnType<typeof setTimeout> | null = null

/** 待删除目标及其子路径下、存在未保存修改的标签名（删除确认提示用） */
const dirtyDeleteTabs = computed(() => {
    const state = deleting.value
    if (!state || !state.entries.length) return []
    const sep = (state.entries[0]?.path ?? '').includes('\\') ? '\\' : '/'
    return openFiles.value
        .filter(
            (f) =>
                isDirty(f) &&
                state.entries.some((e) => f.path === e.path || f.path.startsWith(e.path + sep))
        )
        .map((f) => f.name)
})

/** 删除确认提示文案（多选时汇总说明） */
const deleteMessage = computed(() => {
    const state = deleting.value
    if (!state || !state.entries.length) return ''
    if (state.entries.length > 1) {
        const directories = state.entries.some((entry) => entry.is_dir)
        return `确定将选中的 ${state.entries.length} 个条目移到回收站？${directories ? '其中目录的内容也会一起移入。' : ''}`
    }
    const entry = state.entries[0]
    return `确定将「${entry.name}」${entry.is_dir ? '及其全部内容' : ''}移到回收站？`
})

/** 批量重命名预览（展示前几条结果，供确认前核对） */
const batchRenamePreview = computed(() => {
    const state = batchRename.value
    if (!state) return []
    const seq = batchRenameStart.value
    return state.paths
        .map((p, index) => ({ p, index }))
        .sort((a, b) => a.index - b.index)
        .slice(0, 5)
        .map(({ p }, index) => {
            const name =
                visibleNodes.value.find((n) => n.entry.path === p)?.entry.name ?? baseName(p)
            const ext = extname(name)
            const next =
                batchRenameMode.value === 'prefix'
                    ? `${batchRenameArg.value}${name}`
                    : `${batchRenameArg.value}${seq + index}${ext}`
            return { from: name, to: next }
        })
})

/**
 * 编辑器内容变化回调：同步文件内容并失效 Markdown 预览缓存
 *
 * 编辑模式下不做全量 HTML 转换（打字不卡），切到预览时按需重新渲染；
 * 预览模式下编辑走防抖渲染，合并高频输入。
 *
 * @param file 标签文件
 * @param value 最新内容
 */
function onContentChange(file: OpenFile, value: string): void {
    file.content = value
    tabs.updateDraftFormat(file)
    onContentChanged(file)
}

/**
 * 点击树节点：目录展开 / 收起，文件打开
 *
 * @param node 目录树节点
 */
function onNodeClick(node: TreeNode): void {
    if (node.entry.is_dir) {
        void toggleNode(node)
    } else {
        void openEntry(node.entry)
    }
}

/**
 * 树节点点击分发：Ctrl/Shift 走多选逻辑，普通点击选中并打开 / 展开
 *
 * @param flat 点击的树节点
 * @param event 鼠标事件
 */
function onItemClick(flat: FlatNode, event: MouseEvent): void {
    if (
        (event.ctrlKey || event.metaKey || event.shiftKey) &&
        !selectionCount.value &&
        activePath.value &&
        visibleNodes.value.some((node) => node.entry.path === activePath.value)
    ) {
        focusFileSelection(activePath.value)
    }
    if (onItemSelect(flat, event)) return
    onNodeClick(flat.node)
}

/**
 * 定位当前打开的文件：收拢目录树并展开文件所在目录链，聚焦选中该文件
 */
async function locateActiveFile(): Promise<void> {
    const file = activeFile.value
    if (!file) return
    const directory = await revealInTree(parentDir(file.path))
    if (directory?.children === null) await loadChildren(directory)
    if (!(await selectTreeFile(file.path))) {
        showToast('无法定位：文件不在当前目录树内', 'error')
    }
}

/** 刷新目录条目和转换关联，工具栏与 F5 共用入口。 @author xiangwei */
function refreshBrowser(): void {
    void refreshTree()
    void loadConvertLinks()
}

/**
 * 用系统默认应用打开转换产物的原始文档（.doc / .docx / .xls / .xlsx）
 *
 * 转换产物 .md 行的悬浮按钮触发；原始文档路径来自转换关联（convertedFrom）。
 *
 * @param mdPath 转换产物 .md 路径
 */
function openSourceDoc(mdPath: string): void {
    const link = convertedFrom(mdPath)
    if (!link) return
    void openWithSystem(link.source_path, baseName(link.source_path))
}

/**
 * 选中文件行并滚动到可见位置；转换产物或原文被隐藏时切到对应目录视图。
 */
async function selectTreeFile(path: string): Promise<boolean> {
    if (!isWithinDirectory(path, treeRootPath.value)) return false
    const converted = new Set(convertedFrom(path) ? [path] : [])
    if (!isVisibleInDirectoryView(path, false, directoryView.value, converted)) {
        directoryView.value = directoryView.value === 'human' ? 'ai' : 'human'
        await nextTick()
    }
    if (!visibleNodes.value.some((node) => node.entry.path === path)) return false
    browserCollapsed.value = false
    focusFileSelection(path)
    await nextTick()
    scrollTreeFile(path)
    return true
}

/**
 * 处理外部发起的目录定位和文件打开，等工作台就绪后以实际目录条目决定打开方式。
 */
async function handleRouteTarget(): Promise<void> {
    if (!workspaceReady.value || !routeTargetsReady.value || route.path !== '/files') return
    const { dir, file, external, ...query } = route.query
    const target = dir ?? file ?? external
    if (typeof target !== 'string' || !target) return
    if (await router.replace({ path: '/files', query })) return
    if (target === dir) {
        await revealInTree(target)
        return
    }

    const consumed = router.currentRoute.value
    const parent = parentDir(target)
    const directory = await revealInTree(parent)
    const findEntry = (entries: FileEntry[] | undefined): FileEntry | undefined =>
        entries?.find((entry) => entry.path === target && !entry.is_dir)
    let entry = findEntry(directory?.children?.map((child) => child.entry))
    if (!entry && directory) {
        await loadChildren(directory)
        entry = findEntry(directory.children?.map((child) => child.entry))
    } else if (!entry) {
        entry = findEntry(await callApi(() => desktopApi.file.list(parent), '读取文件目录失败'))
    }
    if (router.currentRoute.value !== consumed || !workspaceActive) return
    if (!entry) {
        showToast(`找不到文件「${baseName(target)}」`, 'error')
        return
    }
    void selectTreeFile(entry.path)
    await openEntry(entry)
}

/** 命令只切换仍存在的标签，不重新从磁盘读取。 */
function handleWorkspaceCommand(): void {
    if (!workspaceActive || !workspaceReady.value || route.path !== '/files') return
    const { tab, draft, ...query } = route.query
    if (typeof tab !== 'string' && draft !== '1') return
    void router.replace({ path: '/files', query })
    if (typeof tab === 'string') {
        const pane = panes.findPaneByPath(tab)
        if (pane) activePath.value = tab
        else showToast('文件标签已关闭', 'info')
    } else {
        void createTempTab()
    }
}

/**
 * 拖拽落定：保存滚动位置 → 移动标签到目标窗格 → 恢复滚动位置与光标
 *
 * 跨窗格移动会让编辑器实例销毁重建（CodeMirror 实例随 DOM 结构变化重新挂载），
 * 因此必须在移动前记录滚动位置、移动后写回；光标同理由新实例重新读取。
 *
 * @param path 标签路径
 * @param fromPaneId 源窗格 id
 * @param toPaneId 目标窗格 id
 * @param edge 落点（四边拆分 / center 并入）
 * @param beforePath 中心落点的插入锚点
 */
async function dropTab(
    path: string,
    fromPaneId: string,
    toPaneId: string,
    edge: PaneEdge,
    beforePath: string | null
): Promise<void> {
    tabs.saveAllScrollPositions()
    panes.moveTab(path, fromPaneId, toPaneId, edge, beforePath)
    await nextTick()
    await tabs.restoreScrollPosition(path)
    const editor = tabs.editorRefs.get(path)
    if (editor) {
        cursorPos.value = editor.getCursor()
    }
}

/**
 * 把标签拆分到指定方向的新窗格（标签右键菜单）
 *
 * 窗格内仅此一个标签时不拆分（拆完原窗格立即清空会被合并回去，等于无操作）。
 *
 * @param path 标签路径
 * @param edge 拆分方向
 */
async function splitTabTo(path: string, edge: SplitEdge): Promise<void> {
    const pane = panes.findPaneByPath(path)
    if (!pane) return
    if (pane.paths.length <= 1) {
        showToast('当前窗格只有这一个标签，无需拆分', 'info')
        return
    }
    await dropTab(path, pane.id, pane.id, edge, null)
}

/** 标签右键菜单：把当前标签拆分到右侧新窗格 */
function menuSplitRight(): void {
    const menu = tabMenu.value
    tabMenu.value = null
    if (menu) {
        void splitTabTo(menu.path, 'right')
    }
}

/** 标签右键菜单：把当前标签拆分到下方新窗格 */
function menuSplitDown(): void {
    const menu = tabMenu.value
    tabMenu.value = null
    if (menu) {
        void splitTabTo(menu.path, 'bottom')
    }
}

// ---------- 编辑状态栏（光标行列 / 缩进切换 / 编码显示） ----------

/** 状态栏缩进档位（点击循环切换） */
const INDENT_OPTIONS = [2, 4, 8]
/** 状态栏缩进持久化键 */
const INDENT_KEY = 'corex-editor-indent'

/** 光标位置（状态栏行 / 列，1 起始；编辑器上报或切换标签后回填） */
const cursorPos = ref({ line: 1, col: 1 })
/** 缩进宽度（空格，默认 4；点击状态栏循环 2 / 4 / 8，localStorage 持久化） */
const indentSize = ref(loadStoredIndent())

/**
 * 读取持久化的缩进宽度（非法 / 缺失回退默认 4）
 *
 * @returns 缩进档位
 */
function loadStoredIndent(): number {
    try {
        const saved = Number(localStorage.getItem(INDENT_KEY))
        return INDENT_OPTIONS.includes(saved) ? saved : 4
    } catch {
        return 4
    }
}

/**
 * 点击状态栏循环切换缩进宽度（2 → 4 → 8 → 2）
 */
function cycleIndent(): void {
    const index = INDENT_OPTIONS.indexOf(indentSize.value)
    indentSize.value = INDENT_OPTIONS[(index + 1) % INDENT_OPTIONS.length]
    try {
        localStorage.setItem(INDENT_KEY, String(indentSize.value))
    } catch {
        // 本地存储不可用：仅本次会话生效
    }
}

/**
 * 编码显示文案（状态栏展示用）
 *
 * @param encoding 检测编码
 * @returns 展示文案
 */
function encodingLabel(encoding: string): string {
    const map: Record<string, string> = {
        'utf-8': 'UTF-8',
        'utf-16le': 'UTF-16 LE',
        'utf-16be': 'UTF-16 BE',
        gb18030: 'GB18030'
    }
    return map[encoding] ?? encoding.toUpperCase()
}

/**
 * 编辑器光标上报（FileEditor cursor-change 事件）
 *
 * @param cursor 光标行列（1 起始）
 */
function onCursorChange(cursor: { line: number; col: number }): void {
    cursorPos.value = cursor
}

// 切换标签后从编辑器实例回填光标位置（实例已挂载，实时上报尚未发生）
watch(activePath, () => {
    void nextTick(() => {
        const editor = currentEditor()
        if (editor) {
            cursorPos.value = editor.getCursor()
        }
    })
})

// 编辑器窗格共享上下文：窗格组件（递归渲染）经 inject 取用，
// 避免把文件池 / 编辑器实例 / 查找栏等十几项状态逐层透传 props
providePaneContext({
    statusTarget,
    openFiles,
    findFile: (path) => openFiles.value.find((file) => file.path === path),
    isDirty,
    panes,
    wrapFileTabs,
    activateTab: (paneId, path) => panes.activateTab(paneId, path),
    activatePane: (paneId) => panes.activatePane(paneId),
    closeTab: (file) => requestClose(file),
    openTabMenu,
    createTempTab: () => void createTempTab(),
    saveActive: () => void saveActive(),
    openWithSystem: (path, name) => void openWithSystem(path, name),
    dropTab,
    setEditorRef,
    onContentChange,
    onCursorChange,
    cursorPos,
    indentSize,
    cycleIndent,
    changeFileExt: (file, ext) => void changeFileExt(file, ext),
    encodingLabel,
    canPreview,
    htmlPreviewSrc,
    setHtmlIframeRef,
    setMarkdownRef,
    onMarkdownClick,
    markdownBodyOf,
    blockSource,
    replaceBlock,
    search: {
        open: editorSearchOpen,
        findText: editorFindText,
        replaceText: editorReplaceText,
        matchInfo: editorMatchInfo,
        replaceOpen: editorReplaceOpen,
        inputRef: findInputRef,
        toggle: toggleEditorSearchBar,
        close: closeEditorSearch,
        findNext: editorFindNext,
        findPrev: editorFindPrev,
        replaceNext: editorReplaceNext,
        replaceAll: editorReplaceAll
    },
    autoSaveEnabled
})

/**
 * 打开文件 / 目录树节点右键菜单（定位时贴近视口边缘）
 *
 * @param flat 扁平化可见节点
 * @param event 鼠标事件
 */
async function openItemMenu(flat: FlatNode, event: MouseEvent): Promise<void> {
    tabMenu.value = null
    treeMenu.value = null
    // 右键已选中条目时复制作用于全部选中，否则仅作用于该条目（并改为选中它）
    const paths = resolveMenuPaths(flat)
    itemMenu.value = { entry: flat.entry, paths, x: event.clientX, y: event.clientY }
    const menu = itemMenu.value
    await nextTick()
    const element = itemMenuRef.value
    if (!element || itemMenu.value !== menu) return
    menu.x = Math.max(8, Math.min(menu.x, window.innerWidth - element.offsetWidth - 8))
    menu.y = Math.max(8, Math.min(menu.y, window.innerHeight - element.offsetHeight - 8))
}

/** 从目录树进入与任务详情页相同的任务工作区。 */
function menuFocusTask(): void {
    const task = menuTask.value
    itemMenu.value = null
    if (!task || taskWorkspace.value?.taskId === task.task_id) return
    enterTaskWorkspace(
        { id: task.task_id, title: task.task_title, workdir: task.workdir },
        dataRoot.value
    )
}

/**
 * 条目右键菜单：在指定目录下新建文件 / 目录
 *
 * 创建位置为右键的目录（根节点时为数据目录根），并打开新建弹窗。
 *
 * @param isDir 是否新建目录
 */
function menuCreate(isDir: boolean): void {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu || !menu.entry.is_dir) return
    // 把右键的目录设为创建位置（数据目录根时清空表示根目录）
    selectedDir.value = menu.entry.path === dataRoot.value ? '' : menu.entry.path
    openCreate(isDir)
}

/** 将名称、绝对路径或带绝对路径的磁盘文本写入剪贴板。 */
async function menuCopyText(kind: 'name' | 'path' | 'prompt'): Promise<void> {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu) return
    const { name, path } = menu.entry
    const copied = await callApi(
        async () => {
            const file = kind === 'prompt' ? await desktopApi.file.read(path) : null
            const content = file ? `${path}\n\n${file.text}` : kind === 'name' ? name : path
            await navigator.clipboard.writeText(content)
            return true
        },
        kind === 'prompt' ? '复制为提示词失败' : '复制失败'
    )
    if (copied) showToast('已复制到剪贴板', 'success')
}

/** 条目右键菜单：用系统默认应用打开文件。 */
function menuOpenWithSystem(): void {
    const entry = itemMenu.value?.entry
    itemMenu.value = null
    if (entry) void openWithSystem(entry.path, entry.name)
}

/** 标签右键菜单：用系统默认应用打开对应文件。 */
function menuOpenTabWithSystem(): void {
    const path = tabMenu.value?.path
    tabMenu.value = null
    if (path) void openWithSystem(path, baseName(path))
}

/** 在文件管理器中打开右键点击的目录或定位文件。 */
async function menuReveal(): Promise<void> {
    const path = itemMenu.value?.entry.path
    itemMenu.value = null
    if (path) await callApi(() => desktopApi.file.open(path, true), '在文件管理器打开失败')
}

/** 条目右键菜单：收藏或取消收藏当前文件。 */
function menuToggleFavorite(): void {
    const entry = itemMenu.value?.entry
    itemMenu.value = null
    if (entry && !entry.is_dir) favorites.toggle(entry.path)
}

/** 按绝对路径打开收藏文件，不切换任务工作区，也不要求文件在当前树中可见。 */
async function openFavorite(path: string): Promise<void> {
    if (!isWithinDirectory(path, dataRoot.value)) {
        showToast('收藏文件不在当前文件管理根目录内', 'error')
        return
    }
    const entries = await callApi(() => desktopApi.file.list(parentDir(path)), '打开收藏文件失败')
    if (!entries || !favoritesOpen.value || !favoritePaths.value.includes(path)) return
    const entry = entries.find((item) => item.path === path && !item.is_dir)
    if (!entry) {
        showToast('找不到收藏文件', 'error')
        return
    }
    favoritesOpen.value = false
    await openEntry(entry)
}

/** 复制包含内嵌图片的 Markdown 分享副本，不修改原文件。 @author xiangwei */
async function menuShareMarkdown(): Promise<void> {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu) return
    const file = openFiles.value.find((item) => item.path === menu.entry.path)
    const shared = await callApi(async () => {
        await desktopApi.file.shareMarkdown(
            menu.entry.path,
            file && !file.loading ? file.content : undefined
        )
        return true
    }, '分享文件失败')
    if (shared) showToast('分享文件已复制，可粘贴到聊天窗口或文件管理器', 'success')
}

/** 条目右键菜单：重命名 */
function menuRename(): void {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu) return
    renaming.value = menu.entry
    renameName.value = menu.entry.name
}

/** 条目右键菜单：删除（多选时作用于全部选中条目） */
function menuDelete(): void {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu || !menu.paths.length) return
    openDeleteConfirm(menu.paths)
}

/**
 * 打开删除确认弹窗（支持多选批量删除）
 *
 * @param paths 待删除条目路径列表
 */
function openDeleteConfirm(paths: string[]): void {
    const entries = paths
        .map((p) => visibleNodes.value.find((n) => n.entry.path === p)?.entry)
        .filter((e): e is FileEntry => Boolean(e))
    if (!entries.length) return
    deleting.value = { entries }
}

/** Delete 键：删除当前选中的条目（多选时全部删除） */
function deleteSelection(): void {
    if (selectionCount.value <= 0) return
    openDeleteConfirm(Array.from(selectedPaths.value))
}

/** 条目右键菜单：复制文件 / 目录到系统剪贴板（可在其他程序中粘贴，多选时复制全部选中） */
async function menuCopyToClipboard(): Promise<void> {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu) return
    // 关键：itemMenu 是响应式对象，menu.paths 是 Vue 响应式代理数组，
    // 直接传给 IPC 会被 structured clone 拒绝（An object could not be cloned），
    // 必须先转成普通数组（与 copySelection 一致）
    const paths = Array.from(menu.paths)
    const ok = await callApi(() => desktopApi.file.copyToClipboard(paths), '复制失败')
    // 后端写入失败（返回 false，异常已在主进程日志落盘）时给出明确提示
    if (ok === false) {
        showToast('复制失败，请查看日志 data/logs', 'error')
        return
    }
    if (ok) {
        // 复制成功即取消剪切态（与资源管理器一致：剪切后复制，粘贴语义改为复制）
        cutPaths.value = new Set()
    }
}

/** 条目右键菜单：剪切文件 / 目录（标记待移动，随后粘贴到目标目录；多选时剪切全部选中） */
function menuCut(): void {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu || !menu.paths.length) return
    markCut(menu.paths)
}

/** 条目右键菜单：粘贴到该目录（存在剪切待移动条目时移动，否则从系统剪贴板复制） */
async function menuPaste(): Promise<void> {
    const menu = itemMenu.value
    itemMenu.value = null
    if (!menu || !menu.entry.is_dir) return
    await pasteIntoDir(menu.entry.path === dataRoot.value ? '' : menu.entry.path)
}

/** 目录树空白处右键菜单：打开（新建 / 粘贴目标为选中目录或根目录） */
function openTreeMenu(event: MouseEvent): void {
    tabMenu.value = null
    itemMenu.value = null
    const menuWidth = 150
    const menuHeight = 168
    const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8))
    const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
    treeMenu.value = { x, y }
}

/** 目录区域右键菜单：在文件管理器中打开当前目录。 */
function menuRevealDirectory(): void {
    treeMenu.value = null
    void openInExplorer()
}

/** 目录树空白处右键菜单：新建（在选中目录或根目录下创建） */
function menuCreateFromTree(isDir: boolean): void {
    treeMenu.value = null
    // 空白处右键时沿用当前选中目录（空表示根目录）
    selectedDir.value = selectedDir.value === dataRoot.value ? '' : selectedDir.value
    openCreate(isDir)
}

/** 目录树空白处右键菜单：粘贴到选中目录或根目录（存在剪切待移动条目时移动） */
async function menuPasteToTree(): Promise<void> {
    treeMenu.value = null
    await pasteIntoDir(selectedDir.value === dataRoot.value ? '' : selectedDir.value)
}

/**
 * 同名冲突预检并弹窗选择处理方式（移动 / 粘贴 / 复制共用）
 *
 * 无冲突时直接返回 skip；有冲突时弹窗等待用户选择，取消返回 cancel。
 *
 * @param paths 源路径列表
 * @param toDir 目标目录（空串表示文件管理根目录）
 * @param action 操作描述（弹窗标题用）
 * @returns 处理方式（skip / overwrite / rename / cancel）
 */
async function resolveConflicts(
    paths: string[],
    toDir: string,
    action: '移动' | '粘贴'
): Promise<ConflictMode | 'cancel'> {
    const conflicts = await callApi(
        () => desktopApi.file.checkConflicts(paths, toDir),
        '检查冲突失败'
    )
    if (conflicts === undefined) return 'cancel'
    if (!conflicts.length) return 'skip'
    return askConflictChoice(action, conflicts)
}

/**
 * 弹出同名冲突选择弹窗，等待用户选择处理方式
 *
 * @param action 操作描述
 * @param conflicts 冲突条目列表
 * @returns 用户选择的处理方式
 */
function askConflictChoice(
    action: '移动' | '粘贴',
    conflicts: FileConflictInfo[]
): Promise<ConflictMode | 'cancel'> {
    return new Promise((resolve) => {
        conflictDialog.value = {
            action,
            conflicts,
            resolve: (mode) => {
                conflictDialog.value = null
                resolve(mode)
            }
        }
    })
}

/**
 * 执行批量移动（移动前已完成冲突预检）
 *
 * 移动成功后同步路径引用、记录撤销历史；失败条目随返回值交由调用方处理（剪切态保留等）。
 *
 * @param paths 源路径列表
 * @param toDir 目标目录（空串表示文件管理根目录）
 * @param onConflict 同名冲突处理方式
 * @returns 移动失败的源路径列表
 */
async function doMove(paths: string[], toDir: string, onConflict: ConflictMode): Promise<string[]> {
    const result = await callApi(
        () => desktopApi.file.move(paths, toDir, { onConflict }),
        '移动失败'
    )
    if (!result) return paths
    // 同步已打开标签 / 选中目录 / 二进制提示中的路径引用（仅成功移动的条目）
    for (const item of result.moved) {
        syncPathsAfterRename(item.from, item.to)
    }
    recordMove(result.moved)
    if (result.failed.length) {
        showToast(`已移动 ${result.moved.length} 个条目，${result.failed.length} 个失败`, 'error')
    }
    await ensureNodeLoaded(toDir)
    await refreshTree()
    // 清空多选（已移动的旧路径失效，避免再次 Ctrl+X 剪切不存在的路径）
    clearFileSelection()
    // 被移动的条目若处于剪切态（如剪切后用拖拽移动），移动成功后从剪切态移除，避免再被 Ctrl+V 挪一次
    removeCutPaths(result.moved.map((m) => m.from))
    return result.failed.map((f) => f.path)
}

/**
 * 从剪切态移除一批路径及其子路径（移动 / 删除成功后调用）
 *
 * @param paths 已成功移动 / 删除的路径列表
 */
function removeCutPaths(paths: string[]): void {
    if (!cutPaths.value.size || !paths.length) return
    const sep = (paths[0] ?? '').includes('\\') ? '\\' : '/'
    const removed = new Set(paths)
    cutPaths.value = new Set(
        Array.from(cutPaths.value).filter(
            (p) =>
                !removed.has(p) &&
                !Array.from(removed).some((r) => r !== p && p.startsWith(r + sep))
        )
    )
}

/**
 * 移动前预检：不能移入自身 / 子目录、同名冲突弹窗选择后执行移动
 *
 * @param paths 源路径列表
 * @param toDir 目标目录（空串表示文件管理根目录）
 * @returns 移动失败的源路径列表
 */
async function moveToDirWithConflicts(paths: string[], toDir: string): Promise<string[]> {
    if (!paths.length) return []
    // 多选拖动时目标目录可能处于选中集内（把其余条目拖到多选中的某个目录），
    // 目标自身不是源：先剔除再校验，避免误报「移动到自身或其子目录内」
    const sources = paths.filter((p) => p !== toDir)
    if (!sources.length) {
        showToast('不能移动到自身或其子目录内', 'error')
        return paths
    }
    // 前置校验：不能移动到自身或其子目录内（避免逐条失败）
    const sep = (sources[0] ?? '').includes('\\') ? '\\' : '/'
    if (sources.some((s) => toDir && toDir.startsWith(s + sep))) {
        showToast('不能移动到自身或其子目录内', 'error')
        return paths
    }
    const mode = await resolveConflicts(sources, toDir, '移动')
    if (mode === 'cancel') return paths
    return doMove(sources, toDir, mode)
}

/**
 * 执行剪切移动：把剪切待移动条目批量移动到目标目录（含冲突预检）
 *
 * 失败条目保留在剪切态便于处理后重试；全部成功则清空。
 *
 * @param toDir 目标目录（空串表示文件管理根目录）
 */
async function doMoveCutTo(toDir: string): Promise<void> {
    const paths = Array.from(cutPaths.value)
    if (!paths.length) return
    const failed = await moveToDirWithConflicts(paths, toDir)
    cutPaths.value = new Set(failed)
}

/**
 * 粘贴系统剪贴板（或显式源列表）中的文件到指定目录（根目录时传空串）
 *
 * @param toDir 目标目录（空表示根目录）
 * @param sources 显式源路径列表（缺省读系统剪贴板）
 * @param onConflict 同名冲突处理方式（缺省 skip）
 */
async function doPaste(
    toDir: string,
    sources?: string[],
    onConflict?: ConflictMode
): Promise<void> {
    let expectedCount = sources?.length
    if (sources && onConflict === 'skip') {
        const conflicts = await callApi(
            () => desktopApi.file.checkConflicts(sources, toDir),
            '检查冲突失败'
        )
        if (!conflicts) return
        expectedCount = sources.length - conflicts.length
    }
    const entries = await callApi(
        () =>
            desktopApi.file.paste(
                toDir || undefined,
                sources,
                onConflict ? { onConflict } : undefined
            ),
        '粘贴失败'
    )
    if (!entries) return
    if (expectedCount !== undefined && entries.length < expectedCount) {
        showToast(`粘贴失败：${expectedCount - entries.length} 个条目未能复制`, 'error')
    }
    if (!entries.length) return
    recordPaste(sources ?? [], entries)
    await ensureNodeLoaded(toDir)
    await refreshTree()
}

/**
 * 粘贴到指定目录：存在剪切待移动条目时执行移动（批量），否则从系统剪贴板复制
 *
 * 快捷键 Ctrl+V 与目录右键「粘贴」共用；复制前预检同名冲突并弹窗选择处理方式。
 *
 * @param toDir 目标目录（空串表示文件管理根目录）
 */
async function pasteIntoDir(toDir: string): Promise<void> {
    if (cutPaths.value.size > 0) {
        await doMoveCutTo(toDir)
        return
    }
    // 普通粘贴：先读剪贴板源并预检冲突，弹窗选择后执行复制
    const sources = await callApi(() => desktopApi.file.clipboardPaths(), '读取剪贴板失败')
    if (sources === undefined) return
    if (!sources.length) {
        showToast('粘贴失败：剪贴板中没有文件', 'error')
        return
    }
    const mode = await resolveConflicts(sources, toDir, '粘贴')
    if (mode === 'cancel') return
    await doPaste(toDir, sources, mode)
}

/**
 * 标记一批路径为剪切待移动态（Ctrl+X / 菜单「剪切」触发）
 *
 * 覆盖旧的剪切标记，并给出操作提示；条目淡化显示由 is-cut 驱动。
 *
 * @param paths 待移动的条目路径列表
 */
function markCut(paths: string[]): void {
    const list = paths.filter((p) => p && p.trim())
    if (!list.length) return
    cutPaths.value = new Set(list)
}

/**
 * 快捷键复制当前条目到系统剪贴板（Ctrl+C）
 *
 * 多选优先复制全部选中条目；其次为激活标签文件，再次为选中的目录。
 */
async function copyCurrentItem(): Promise<void> {
    if (selectionCount.value > 0) {
        await copySelection()
        return
    }
    const file = activeFile.value
    if (file) {
        const ok = await callApi(() => desktopApi.file.copyToClipboard([file.path]), '复制失败')
        if (ok === false) {
            showToast('复制失败，请查看日志 data/logs', 'error')
        } else if (ok) {
            // 复制成功即取消剪切态（与资源管理器一致）
            cutPaths.value = new Set()
        }
        return
    }
    if (selectedDir.value) {
        const ok = await callApi(
            () => desktopApi.file.copyToClipboard([selectedDir.value]),
            '复制失败'
        )
        if (ok === false) {
            showToast('复制失败，请查看日志 data/logs', 'error')
        } else if (ok) {
            // 复制成功即取消剪切态（与资源管理器一致）
            cutPaths.value = new Set()
        }
        return
    }
    showToast('没有可复制的文件（请先打开文件或选中目录）', 'info')
}

/**
 * 复制全部选中条目到系统剪贴板（选中操作条按钮 / Ctrl+C 多选时触发）
 */
async function copySelection(): Promise<void> {
    const paths = Array.from(selectedPaths.value)
    if (!paths.length) return
    const ok = await callApi(() => desktopApi.file.copyToClipboard(paths), '复制失败')
    // 后端写入失败（返回 false，异常已在主进程日志落盘）时给出明确提示
    if (ok === false) {
        showToast('复制失败，请查看日志 data/logs', 'error')
    } else if (ok) {
        // 复制成功即取消剪切态（与资源管理器一致：剪切后复制，粘贴语义改为复制）
        cutPaths.value = new Set()
    }
}

/**
 * 快捷键粘贴到选中目录（Ctrl+V，无选中目录时到根目录）
 *
 * 存在剪切待移动条目时执行移动（批量），否则从系统剪贴板复制。
 */
async function pasteToCurrentDir(): Promise<void> {
    await pasteIntoDir(selectedDir.value === dataRoot.value ? '' : selectedDir.value)
}

/**
 * 快捷键剪切当前条目（Ctrl+X）
 *
 * 多选优先剪切全部选中条目；其次为激活标签文件，再次为选中的目录。
 * 剪切后条目淡化显示，Ctrl+V / 目录右键「粘贴」时移动到目标目录。
 */
function cutCurrentItem(): void {
    let paths: string[] = []
    if (selectionCount.value > 0) {
        paths = Array.from(selectedPaths.value)
    } else if (activeFile.value) {
        paths = [activeFile.value.path]
    } else if (selectedDir.value) {
        paths = [selectedDir.value]
    }
    if (!paths.length) {
        showToast('没有可剪切的文件（请先打开文件或选中目录）', 'info')
        return
    }
    markCut(paths)
}

/**
 * 判断焦点是否在可编辑元素内（编辑器 / 输入框 / 文本域）
 *
 * 焦点在这些元素内时 Ctrl+C / Ctrl+V 保留浏览器原生文本复制粘贴，不触发文件复制。
 *
 * @param target 键盘事件目标
 * @returns 是否在可编辑元素内
 */
function isEditableFocus(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    if (!el) return false
    return Boolean(el.closest('.cm-editor, input, textarea, select, [contenteditable="true"]'))
}

/**
 * 判断文档中是否存在有效的文本选区（非折叠且内容非空白）
 *
 * Markdown 预览等不可编辑区域内的文字也可被选中，此时 Ctrl+C 应保留
 * 原生文本复制，而非触发文件复制。
 *
 * @returns 是否存在文本选区
 */
function hasTextSelection(): boolean {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) return false
    return selection.toString().trim().length > 0
}

// 双击标签栏空白新建临时文件的行为已随编辑器模板迁入 EditorPane 组件

/**
 * 目录树节点拖拽开始：记录源路径，供放置时移动
 *
 * 拖拽已选中的条目时移动全部选中（多选移动），否则仅移动拖拽条目。
 *
 * @param flat 拖拽的树节点
 * @param event 拖拽事件
 */
function onItemDragStart(flat: FlatNode, event: DragEvent): void {
    const selected = selectedPaths.value
    dragSourcePaths =
        selected.size > 1 && selected.has(flat.entry.path)
            ? Array.from(selected)
            : [flat.entry.path]
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', flat.entry.path)
    }
}

/**
 * 目录树节点拖拽悬停：目录作为移动目标并高亮，非目录交由容器（移动至根目录）
 *
 * @param flat 悬停的树节点
 * @param event 拖拽事件
 */
function onItemDragOver(flat: FlatNode, event: DragEvent): void {
    if (!flat.entry.is_dir) return
    event.preventDefault()
    // 目录作为移动目标时阻断冒泡，避免容器覆盖目标高亮（非目录放行给容器 → 根目录）
    event.stopPropagation()
    if (event.dataTransfer) {
        // 按住 Ctrl 拖拽为复制（与资源管理器语义一致）
        event.dataTransfer.dropEffect = event.ctrlKey || event.metaKey ? 'copy' : 'move'
    }
    dragTargetPath.value = flat.entry.path
}

/** 目录树容器拖拽悬停：允许拖到空白处（移动至根目录） */
function onTreeDragOver(event: DragEvent): void {
    event.preventDefault()
    if (event.dataTransfer) {
        // 按住 Ctrl 拖拽为复制（与资源管理器语义一致）
        event.dataTransfer.dropEffect = event.ctrlKey || event.metaKey ? 'copy' : 'move'
    }
    dragTargetPath.value = null
}

/**
 * 目录树节点放置：目录内移动 / 复制，非目录放行给容器（根目录）
 *
 * @param flat 放置的树节点
 * @param event 拖拽事件
 */
async function onItemDrop(flat: FlatNode, event: DragEvent): Promise<void> {
    if (!flat.entry.is_dir) return
    event.preventDefault()
    event.stopPropagation()
    dragTargetPath.value = null
    await handleDrop(flat.entry.path, event)
}

/** 目录树容器放置：移动 / 复制到根目录 */
async function onTreeDrop(event: DragEvent): Promise<void> {
    dragTargetPath.value = null
    await handleDrop(treeRootPath.value, event)
}

/**
 * 统一处理放置：内部拖拽为移动，外部（系统资源管理器等）拖入为复制
 *
 * @param toDir 目标目录（根目录时为空串）
 * @param event 放置事件
 */
async function handleDrop(toDir: string, event: DragEvent): Promise<void> {
    const target = toDir || ''
    // 外部程序文件拖入：复制进目标目录（预检冲突后弹窗选择处理方式）
    if (event.dataTransfer?.types.includes('Files')) {
        const paths = await getDroppedFilePaths(Array.from(event.dataTransfer.files))
        if (!paths.length) {
            showToast('无法读取拖入的文件（仅桌面应用支持）', 'error')
            return
        }
        const mode = await resolveConflicts(paths, target, '粘贴')
        if (mode === 'cancel') return
        await doPaste(target, paths, mode)
        return
    }
    // 内部拖拽：移动源条目（单个或全部选中）到目标目录；
    // 按住 Ctrl 拖拽为复制（与资源管理器语义一致）
    const sources = dragSourcePaths
    dragSourcePaths = null
    if (!sources?.length) return
    if (event.ctrlKey || event.metaKey) {
        const mode = await resolveConflicts(sources, target, '粘贴')
        if (mode === 'cancel') return
        await doPaste(target, sources, mode)
        return
    }
    await moveToDirWithConflicts(sources, target)
}

/** 拖拽结束：清理拖拽状态（源路径与目标高亮） */
function onItemDragEnd(): void {
    dragSourcePaths = null
    dragTargetPath.value = null
}

/**
 * 取外部拖入文件的真实路径
 *
 * Electron 渲染进程经 webUtils 获取；浏览器模式（开发调试）无 electron 模块，
 * 退回兼容的 File.path 字段，仍取不到时忽略该文件。
 *
 * @param files 拖入的文件对象列表
 * @returns 文件真实路径列表
 */
async function getDroppedFilePaths(files: File[]): Promise<string[]> {
    const paths: string[] = []
    for (const file of files) {
        let real = ''
        try {
            const { webUtils } = await import('electron')
            real = webUtils.getPathForFile(file)
        } catch {
            // 浏览器模式：无 electron 模块，尝试兼容字段
            real = (file as File & { path?: string }).path ?? ''
        }
        if (real) {
            paths.push(real)
        }
    }
    return paths
}

/**
 * 提交重命名（重命名弹窗确定）
 */
async function submitRename(): Promise<void> {
    const entry = renaming.value
    const newName = renameName.value.trim()
    renaming.value = null
    if (!entry) return
    if (!newName || newName === entry.name) return
    if (newName === '.' || newName === '..' || newName.includes('/') || newName.includes('\\')) {
        showToast('名称无效或包含路径分隔符', 'error')
        return
    }
    const ok = await callApi(() => desktopApi.file.rename(entry.path, newName), '重命名失败')
    if (!ok) return
    showToast(`已重命名为 ${newName}`, 'success')
    // 同步已打开标签 / 选中目录中的路径引用，并记录撤销历史
    const newPath = joinPath(parentDir(entry.path), newName)
    syncPathsAfterRename(entry.path, newPath)
    recordRename(entry.path, newPath)
    await refreshTree()
}

/**
 * 修改文件扩展名（状态栏「文件类型」选择后触发）
 *
 * 文件名主体不变、仅替换最后一段扩展名；点开头的隐藏文件（.gitignore 等）
 * 与无扩展名文件在主体后追加扩展名。目标重名时由重命名接口拒绝并提示。
 *
 * @param file 标签文件
 * @param ext 新扩展名（不含点，如 md / json）
 */
async function changeFileExt(file: OpenFile, ext: string): Promise<void> {
    if (file.temp) {
        tabs.updateDraftFormat(file, ext)
        return
    }
    const oldPath = file.path
    const oldName = baseName(oldPath)
    const dot = oldName.lastIndexOf('.')
    // 隐藏文件与无扩展名文件：主体取整个文件名
    const stem = dot > 0 ? oldName.slice(0, dot) : oldName
    const newName = `${stem}.${ext}`
    if (newName === oldName) return
    // 标签以路径为 key，改名会重建编辑器实例：先保存滚动位置，重建后再恢复
    tabs.saveAllScrollPositions()
    const ok = await callApi(() => desktopApi.file.rename(oldPath, newName), '修改文件类型失败')
    if (!ok) return
    const newPath = joinPath(parentDir(oldPath), newName)
    syncPathsAfterRename(oldPath, newPath)
    recordRename(oldPath, newPath)
    await refreshTree()
    await restoreScrollPosition(newPath)
    showToast(`已修改为 ${newName}`, 'success')
}

/**
 * F2 重命名：单选中条目走重命名弹窗，多选走批量重命名
 */
function renameFocus(): void {
    const paths = Array.from(selectedPaths.value)
    if (paths.length === 1) {
        const entry = visibleNodes.value.find((n) => n.entry.path === paths[0])?.entry
        if (entry) {
            renaming.value = entry
            renameName.value = entry.name
        }
        return
    }
    if (paths.length > 1) {
        openBatchRename(paths)
    }
}

/**
 * 打开批量重命名弹窗（F2 多选时触发）
 *
 * @param paths 待重命名的条目路径列表
 */
function openBatchRename(paths: string[]): void {
    const valid = paths.filter((p) => visibleNodes.value.some((n) => n.entry.path === p))
    if (!valid.length) return
    batchRename.value = { paths: valid }
    batchRenameMode.value = 'prefix'
    batchRenameArg.value = ''
    batchRenameStart.value = 1
}

/**
 * 提交批量重命名（加前缀 / 序号重命名，保留扩展名，单个失败不阻断其余）
 */
async function submitBatchRename(): Promise<void> {
    const state = batchRename.value
    const mode = batchRenameMode.value
    const arg = batchRenameArg.value.trim()
    const start = batchRenameStart.value
    batchRename.value = null
    if (!state || !arg) return
    // 按目录树顺序排序，保证序号与预览一致
    const ordered = state.paths.slice().sort((a, b) => {
        const ia = visibleNodes.value.findIndex((n) => n.entry.path === a)
        const ib = visibleNodes.value.findIndex((n) => n.entry.path === b)
        return ia - ib
    })
    const renamed: { from: string; to: string }[] = []
    const failed: { path: string; reason: string }[] = []
    let seq = Math.max(1, start)
    for (const from of ordered) {
        const entry = visibleNodes.value.find((n) => n.entry.path === from)?.entry
        if (!entry) continue
        const nextName =
            mode === 'prefix' ? `${arg}${entry.name}` : `${arg}${seq}${extname(entry.name)}`
        seq++
        if (!nextName || nextName === entry.name) continue
        try {
            await desktopApi.file.rename(from, nextName)
            renamed.push({ from, to: joinPath(parentDir(from), nextName) })
        } catch (error) {
            failed.push({ path: from, reason: errorMessageOf(error) })
        }
    }
    // 同步路径引用并记录撤销历史（作为一次批量操作撤销）
    renamed.forEach((item) => syncPathsAfterRename(item.from, item.to))
    if (renamed.length) {
        recordBatchRename(renamed)
    }
    const label = renamed.length > 1 ? `${renamed.length} 个条目` : baseName(renamed[0]?.from ?? '')
    if (failed.length) {
        showToast(`已重命名 ${renamed.length} 个条目，${failed.length} 个失败`, 'error')
    } else if (renamed.length) {
        showToast(`已重命名 ${label}`, 'success')
    }
    await refreshTree()
}

/**
 * Enter 打开选中的条目：多选时逐个打开（目录展开 / 收起，文本文件开标签）
 */
function openFocus(): void {
    const nodes = Array.from(selectedPaths.value)
        .map((p) => visibleNodes.value.find((n) => n.entry.path === p))
        .filter((n): n is FlatNode => Boolean(n))
    nodes.forEach((n) => onNodeClick(n.node))
}

/**
 * 方向键 / Home / End 在目录树中移动选择焦点（并滚动到可视区域）
 *
 * @param key 按键（ArrowUp / ArrowDown / Home / End）
 */
function moveTreeFocus(key: string): void {
    const dir =
        key === 'ArrowUp' ? 'up' : key === 'ArrowDown' ? 'down' : key === 'Home' ? 'home' : 'end'
    const path = moveFocus(dir)
    if (path) scrollTreeFile(path)
}

/** 滚动目录树，使选中的文件对应行可见。 */
function scrollTreeFile(path: string): void {
    treeListRef.value
        ?.querySelector(`[data-path="${CSS.escape(path)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
}

/**
 * Ctrl+A 全选当前目录下全部可见条目
 */
function selectAllInCurrentDir(): void {
    const dir = selectedDir.value || dataRoot.value
    const paths = visibleNodes.value
        .filter((n) => parentDir(n.entry.path) === dir)
        .map((n) => n.entry.path)
    if (!paths.length) return
    setSelection(paths)
}

// ---------- 撤销 / 重做历史 ----------

/**
 * 提取异常信息文本（批量操作逐个捕获，不弹 Toast）
 *
 * @param error 异常
 * @returns 异常信息字符串
 */
function errorMessageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * 批量移动并同步路径引用（撤销 / 重做副作用共用，单个失败不阻断）
 *
 * @param items 待移动的源 → 目标路径对
 */
async function moveForHistory(items: { from: string; to: string }[]): Promise<void> {
    for (const item of items) {
        try {
            const result = await desktopApi.file.move([item.from], parentDir(item.to))
            if (result.moved.length) {
                syncPathsAfterRename(item.from, item.to)
            }
        } catch {
            // 单个失败跳过，不阻断整体撤销 / 重做
        }
    }
    await refreshTree()
}

/**
 * 重命名并同步路径引用（撤销 / 重做副作用共用）
 *
 * @param from 当前路径
 * @param toName 目标名称
 */
async function renameForHistory(from: string, toName: string): Promise<void> {
    try {
        await desktopApi.file.rename(from, toName)
        syncPathsAfterRename(from, joinPath(parentDir(from), toName))
    } catch {
        // 失败跳过（目标已存在等），不阻断整体撤销 / 重做
    }
    await refreshTree()
}

/**
 * 记录一次移动操作（拖拽 / 剪切粘贴共用）
 *
 * @param items 成功移动的源 → 目标路径对
 */
function recordMove(items: { from: string; to: string }[]): void {
    if (!items.length) return
    const label =
        items.length > 1 ? `移动 ${items.length} 个条目` : `移动 ${baseName(items[0].from)}`
    history.record(
        label,
        async () => {
            // 撤销：逐条移回原位置
            await moveForHistory(items.map((i) => ({ from: i.to, to: i.from })))
        },
        async () => {
            // 重做：逐条再次移动
            await moveForHistory(items)
        }
    )
}

/**
 * 记录一次重命名操作
 *
 * @param from 旧路径
 * @param to 新路径
 */
function recordRename(from: string, to: string): void {
    history.record(
        `重命名 ${baseName(from)}`,
        async () => {
            await renameForHistory(to, baseName(from))
        },
        async () => {
            await renameForHistory(from, baseName(to))
        }
    )
}

/**
 * 记录一次批量重命名操作（撤销时逐条还原）
 *
 * @param items 旧路径 → 新路径对
 */
function recordBatchRename(items: { from: string; to: string }[]): void {
    if (!items.length) return
    history.record(
        `批量重命名 ${items.length} 个条目`,
        async () => {
            for (const item of items.slice().reverse()) {
                await renameForHistory(item.to, baseName(item.from))
            }
        },
        async () => {
            for (const item of items) {
                await renameForHistory(item.from, baseName(item.to))
            }
        }
    )
}

/**
 * 记录一次新建操作（撤销时删除新建条目，重做时重新创建）
 *
 * @param entry 新建的条目
 */
function recordCreate(entry: FileEntry): void {
    history.record(
        `新建 ${entry.name}`,
        async () => {
            try {
                await desktopApi.file.delete([entry.path])
            } catch {
                // 忽略（可能已被手动删除）
            }
            closeTabsUnder(entry.path)
            await refreshTree()
        },
        async () => {
            const parent = parentDir(entry.path)
            const dir = parent === dataRoot.value ? undefined : parent
            try {
                await desktopApi.file.create(dir, entry.name, entry.is_dir)
            } catch {
                // 忽略（同名已存在等）
            }
            await refreshTree()
        }
    )
}

/**
 * 记录一次粘贴 / 复制操作（撤销时删除副本，重做时从原始源重新复制）
 *
 * @param sources 原始源路径列表
 * @param copied 实际复制的条目列表
 */
function recordPaste(sources: string[], copied: FileEntry[]): void {
    if (!copied.length) return
    history.record(
        `粘贴 ${copied.length} 个条目`,
        async () => {
            try {
                await desktopApi.file.delete(copied.map((e) => e.path))
            } catch {
                // 忽略（部分可能已被手动删除）
            }
            copied.forEach((e) => closeTabsUnder(e.path))
            await refreshTree()
        },
        async () => {
            try {
                await desktopApi.file.paste(undefined, sources)
            } catch {
                // 忽略（源已不存在等）
            }
            await refreshTree()
        }
    )
}

/**
 * 打开新建弹窗（在选中目录下创建）
 *
 * @param isDir 是否新建目录
 */
function openCreate(isDir: boolean): void {
    creating.value = { isDir }
    createName.value = isDir ? '新建文件夹' : '新建文件.md'
}

/**
 * 提交新建（新建弹窗确定）
 */
async function submitCreate(): Promise<void> {
    const state = creating.value
    const name = createName.value.trim()
    creating.value = null
    if (!state) return
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
        showToast('名称无效或包含路径分隔符', 'error')
        return
    }
    const entry = await callApi(
        () => desktopApi.file.create(selectedDir.value || undefined, name, state.isDir),
        '新建失败'
    )
    if (!entry) return
    showToast(`已新建 ${entry.name}`, 'success')
    // 记录撤销历史（撤销时删除新建条目）
    recordCreate(entry)
    // 确保父目录在树中展开加载，让新条目可见
    await ensureNodeLoaded(selectedDir.value)
    await refreshTree()
    // 新建文本文件直接开标签编辑，非文本类型仅刷新展示
    if (!entry.is_dir && entry.is_text) {
        await openTab(entry)
    }
}

/**
 * 确认删除（删除确认弹窗确定，支持多选批量删除）
 */
async function confirmDelete(): Promise<void> {
    const state = deleting.value
    deleting.value = null
    if (!state || !state.entries.length) return
    const paths = state.entries.map((e) => e.path)
    const result = await callApi(() => desktopApi.file.trash(paths), '移到回收站失败')
    if (!result) return
    // 关闭已删除路径及其子路径下打开的标签
    result.deleted.forEach((p) => closeTabsUnder(p))
    // 被删除条目若处于剪切态,一并移除(避免后续粘贴尝试移动已不存在的路径)
    removeCutPaths(result.deleted)
    // 选中的目录被删除或位于其下时，回到数据目录根
    const sep = (result.deleted[0] ?? '').includes('\\') ? '\\' : '/'
    for (const p of result.deleted) {
        if (selectedDir.value === p || selectedDir.value.startsWith(p + sep)) {
            selectedDir.value = ''
        }
    }
    const label =
        result.deleted.length > 1
            ? `${result.deleted.length} 个条目`
            : baseName(result.deleted[0] ?? '')
    if (result.failed.length) {
        const failed = `${result.failed.length} 项未移入`
        showToast(
            result.deleted.length
                ? `已移到回收站 ${result.deleted.length} 项，${failed}`
                : `移到回收站失败：${failed}`,
            'error'
        )
    } else if (result.deleted.length) {
        showToast(`已将 ${label} 移到回收站`, 'success')
    }
    clearFileSelection()
    await refreshTree()
}

/**
 * 展开 / 收起编辑器查找 / 替换搜索栏（操作栏搜索按钮触发）
 */
function toggleEditorSearchBar(): void {
    if (editorSearchOpen.value) {
        closeEditorSearch()
    } else {
        openEditorSearchBar()
    }
}

// 标题栏的预览 / 编辑 / 查找按钮作用于当前激活文件，
// 状态经模块级 ref 同步给 App.vue（标题栏与文件状态分属不同层级）。
watch(
    [activeFile, autoSaveEnabled, editorSearchOpen],
    () => {
        const file = activeFile.value
        if (!file || file.external) {
            workspaceTitlebar.value = null
            return
        }
        workspaceTitlebar.value = {
            hasFile: true,
            isMarkdown: file.isMarkdown,
            isHtml: file.isHtml,
            mode: file.mode,
            canPreview: canPreview(file),
            canSave: !file.loading && (file.temp || isDirty(file)),
            temp: Boolean(file.temp),
            autoSaveEnabled: autoSaveEnabled.value && !file.temp,
            searchOpen: editorSearchOpen.value,
            setMode: (mode) => {
                file.mode = mode
            },
            save: () => void saveActive(),
            toggleSearch: toggleEditorSearchBar
        }
    },
    { immediate: true, deep: true }
)

/**
 * HTML 文件预览地址（corex-file 协议，主进程按锚定规则读取并注入统一滚动条样式）
 *
 * 附带 ?t= 主题参数：主进程 handler 按主题向 HTML 注入滚动条配色
 * （iframe 与父页面跨源，父页面无法向 iframe 文档注入样式，只能主进程改写响应）。
 *
 * @param file 标签文件
 * @returns 预览 URL
 */
function htmlPreviewSrc(file: OpenFile): string {
    const theme =
        document.documentElement.dataset.theme ??
        (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    return `${corexFileUrl(file.path)}?t=${theme}`
}

/** HTML 预览 iframe 集合（路径 → iframe，主题切换时刷新 src 让主进程重注入） */
const htmlIframes = new Map<string, HTMLIFrameElement>()
/** HTML iframe 主题监听器（跟随主应用 data-theme 变化） */
let htmlThemeObserver: MutationObserver | null = null

/**
 * 注册 / 移除 HTML 预览 iframe 引用（模板 ref 回调，卸载时传入 null 自动移除）
 *
 * @param path 文件路径
 * @param el iframe 元素（卸载时为 null）
 */
function setHtmlIframeRef(path: string, el: unknown): void {
    if (el) {
        htmlIframes.set(path, el as HTMLIFrameElement)
    } else {
        htmlIframes.delete(path)
    }
}

/**
 * 主题变化时刷新全部 HTML 预览 iframe（重新加载触发主进程按新主题注入滚动条配色）
 */
function refreshHtmlPreviewTheme(): void {
    for (const [path, iframe] of htmlIframes) {
        const file = openFiles.value.find((item) => item.path === path)
        if (file?.isHtml) {
            iframe.src = htmlPreviewSrc(file)
        }
    }
}

/**
 * 建立主题监听：data-theme 变化时刷新全部 HTML 预览 iframe 的滚动条配色
 */
function initHtmlThemeObserver(): void {
    if (htmlThemeObserver) return
    htmlThemeObserver = new MutationObserver(refreshHtmlPreviewTheme)
    htmlThemeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme']
    })
}

/**
 * 展开编辑器查找 / 替换搜索栏并聚焦查找输入框
 *
 * 有选中文本时把选中内容直接带入查找框（Ctrl+F 快捷搜索选中文字）：
 * 优先用传入的 initialText（预览模式选中），否则读编辑器选区；
 * editorFindText 变化会触发 watch 自动应用搜索。
 *
 * @param initialText 初始搜索文本（预览模式选中文字等）
 */
function openEditorSearchBar(initialText?: string): void {
    if (activeFile.value?.external) return
    editorSearchOpen.value = true
    const text = initialText?.trim()
    if (text) {
        editorFindText.value = text
    } else {
        const editor = currentEditor()
        const selected = editor?.getSelectedText() ?? ''
        if (selected.trim()) {
            editorFindText.value = selected
        }
    }
    void nextTick(() => findInputRef.value?.focus())
    // 关键字未变化时 editorFindText 的 watch 不会触发（Ctrl+F 收回保留关键字再展开的场景），
    // 这里主动重放一次搜索恢复高亮
    if (!text && editorFindText.value) {
        void applySearchToActive()
    }
}

/**
 * 收起编辑器查找 / 替换搜索栏并清空搜索状态
 */
function closeEditorSearch(): void {
    editorSearchOpen.value = false
    editorFindText.value = ''
    editorReplaceText.value = ''
    editorMatchInfo.value = null
    editorReplaceOpen.value = false
    if (editorSearchTimer) {
        clearTimeout(editorSearchTimer)
        editorSearchTimer = null
    }
    clearMarkdownSearch()
    const editor = currentEditor()
    editor?.clearSearch()
    editor?.focusEditor()
}

/**
 * Ctrl+F 收回搜索栏：清高亮与匹配计数，但保留关键字
 *
 * 再按一次 Ctrl+F 重新展开时直接带着原关键字继续搜，
 * 不用重新输入；完全关闭（Esc / 切页签）仍走 closeEditorSearch 清空。
 */
function collapseEditorSearch(): void {
    editorSearchOpen.value = false
    editorMatchInfo.value = null
    editorReplaceOpen.value = false
    if (editorSearchTimer) {
        clearTimeout(editorSearchTimer)
        editorSearchTimer = null
    }
    clearMarkdownSearch()
    const editor = currentEditor()
    editor?.clearSearch()
    if (!isPreviewActive()) {
        editor?.focusEditor()
    }
}

/**
 * 查找下一个匹配（Enter / 向下箭头按钮触发），并刷新匹配位置显示
 */
function editorFindNext(): void {
    if (!editorFindText.value) return
    if (isPreviewActive()) {
        markdownSearchGo(1)
        return
    }
    const editor = currentEditor()
    if (!editor) return
    editor.findNextMatch()
    editorMatchInfo.value = editor.getMatchInfo()
}

/**
 * 查找上一个匹配（Shift+Enter / 向上箭头按钮触发），并刷新匹配位置显示
 */
function editorFindPrev(): void {
    if (!editorFindText.value) return
    if (isPreviewActive()) {
        markdownSearchGo(-1)
        return
    }
    const editor = currentEditor()
    if (!editor) return
    editor.findPreviousMatch()
    editorMatchInfo.value = editor.getMatchInfo()
}

/**
 * 替换当前匹配为替换文本（替换按钮触发），并刷新匹配位置显示
 */
function editorReplaceNext(): void {
    if (isPreviewActive()) {
        showToast('预览模式下不支持替换，请切换到编辑模式', 'info')
        return
    }
    const editor = currentEditor()
    if (!editor || !editorFindText.value) return
    editor.replaceCurrent(editorReplaceText.value)
    editorMatchInfo.value = editor.getMatchInfo()
}

/**
 * 替换全部匹配为替换文本（全部替换按钮触发），并刷新匹配位置显示
 */
function editorReplaceAll(): void {
    if (isPreviewActive()) {
        showToast('预览模式下不支持替换，请切换到编辑模式', 'info')
        return
    }
    const editor = currentEditor()
    if (!editor || !editorFindText.value) return
    editor.replaceAllMatches(editorReplaceText.value)
    editorMatchInfo.value = editor.getMatchInfo()
}

/**
 * 窗口失焦时自动保存（仅自动保存开启时生效）
 */
function onWindowBlur(): void {
    if (autoSaveEnabled.value) {
        void autoSaveAll()
    }
}

/**
 * 文档级点击：点击任一右键菜单外部时关闭菜单
 *
 * @param event 鼠标事件
 */
function onDocClick(event: MouseEvent): void {
    const target = event.target as HTMLElement
    if (target.closest('.breadcrumb-menu, .breadcrumb-part')) return
    closeBreadcrumb()
    if (target.closest('.ctx-menu')) return
    tabMenu.value = null
    itemMenu.value = null
    treeMenu.value = null
}

/**
 * 是否有弹窗打开（弹窗打开时忽略页头 Ctrl 快捷键，避免与弹窗内输入冲突，Esc 不受影响）
 */
function hasModalOpen(): boolean {
    return (
        !!closeConfirm.value ||
        !!creating.value ||
        !!renaming.value ||
        !!deleting.value ||
        !!batchRename.value ||
        !!conflictDialog.value ||
        favoritesOpen.value ||
        commitOpen.value ||
        historyOpen.value ||
        !!rollbackTarget.value
    )
}

/**
 * 关闭工作空间内的菜单并清理文件选择。
 */
function onDocumentEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.isComposing) return
    if (breadcrumbTarget || breadcrumbMenu.value) {
        closeBreadcrumb()
        return
    }
    if (isEditableFocus(event.target)) return
    tabMenu.value = null
    itemMenu.value = null
    treeMenu.value = null
    clearFileSelection()
    if (!hasModalOpen() && cutPaths.value.size) {
        cutPaths.value = new Set()
        showToast('已取消剪切', 'info')
    }
}

const workspaceCommands = {
    newTemp: createTempTab,
    save: saveActive,
    close: () => {
        if (activeFile.value) requestClose(activeFile.value)
    },
    nextTab: () => cycleTab(1),
    previousTab: () => cycleTab(-1),
    toggleDirectory: () => (browserCollapsed.value = !browserCollapsed.value),
    commit: openCommit,
    history: openHistory,
    reveal: openInExplorer,
    selectAll: selectAllInCurrentDir,
    copy: copyCurrentItem,
    cut: cutCurrentItem,
    paste: pasteToCurrentDir,
    undo: () => history.undo(),
    redo: () => history.redo(),
    delete: deleteSelection,
    rename: renameFocus,
    open: openFocus,
    up: () => moveTreeFocus('ArrowUp'),
    down: () => moveTreeFocus('ArrowDown'),
    first: () => moveTreeFocus('Home'),
    last: () => moveTreeFocus('End'),
    refresh: refreshBrowser,
    find: findInWorkspace
}

/** 使用当前绑定处理工作空间命令，保留文本编辑和弹窗自身操作。 */
function onDocumentKeydown(event: KeyboardEvent): void {
    const action = shortcutAction(event, 'workspace', 'directory')
    if (!action || !(action in workspaceCommands) || hasModalOpen()) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('.modal-overlay')) return
    if (action !== 'find' && target?.closest('.editor-searchbar')) return
    if (action === 'save' && target?.closest('.md-block-input')) return
    if ((action === 'commit' || action === 'history') && !vcEnabled.value) return
    if (shortcuts[action].group === 'directory' && isEditableFocus(event.target)) return
    if ((action === 'copy' || action === 'cut') && hasTextSelection()) return
    if (action === 'delete' && !selectionCount.value) return
    if (
        event.key === 'Enter' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        target?.closest('button, a[href]')
    )
        return

    event.preventDefault()
    event.stopPropagation()
    void workspaceCommands[action as keyof typeof workspaceCommands]()
}

/** 根据当前编辑模式切换查找栏，并带入已有选区。 */
function findInWorkspace(): void {
    if (editorSearchOpen.value) {
        collapseEditorSearch()
    } else if (activeFile.value?.isHtml && isPreviewActive()) {
        showToast('HTML 预览是独立页面，请切换编辑模式使用查找', 'info')
    } else if (isPreviewActive()) {
        openEditorSearchBar(getPreviewSelection() || '')
    } else if (currentEditor()) {
        openEditorSearchBar()
    }
}

// 首次挂载初始化目录树（根节点），并监听容器尺寸变化同步目录面板宽度上限
onMounted(() => {
    // 树初始化完成后恢复上次会话（标签 / 展开目录 / 面板状态）
    void (async () => {
        await initTree()
        await restoreFileSession()
        workspaceReady.value = true
        void restoreTaskWorkspace()
        handleWorkspaceCommand()
    })()
    if (!panelObserver && panelRef.value) {
        panelObserver = new ResizeObserver(updateBrowserMaxWidth)
        panelObserver.observe(panelRef.value)
    }
    updateBrowserMaxWidth()
    // HTML 预览 iframe 滚动条配色跟随主应用主题
    initHtmlThemeObserver()
})

// 页面挂载与每次切回页签时刷新目录树，并处理 ?dir= 定位请求
// （保留展开状态与已打开标签，编辑内容不清空）
onActivated(async () => {
    workspaceActive = true
    const version = ++activationVersion
    // 根目录可能在设置页变更：检测到变化时重建目录树，
    // 并关闭不在新根目录内的已打开标签（它们已不可读写）
    const root = await callApi(() => desktopApi.file.dataDir(), '获取数据目录失败')
    if (!workspaceActive || version !== activationVersion) return
    if (root && root !== dataRoot.value) {
        if (taskWorkspace.value && taskWorkspace.value.root !== root) leaveTaskWorkspace()
        setDataRoot(root)
        const sep = root.includes('\\') ? '\\' : '/'
        openFiles.value
            .filter((f) => !f.path.startsWith(root + sep))
            .forEach((f) => doClose(f.path))
        // 根目录变更后旧历史路径全部失效，清空撤销 / 重做历史
        history.clear()
    }
    void refreshTree()
    routeTargetsReady.value = true
    void tabs.resumeFileActivity(async () => {
        await loadVcStatus(() => workspaceActive && version === activationVersion)
        return autoSaveEnabled.value
    })
    void loadTaskWorkdirs()
    void loadConvertLinks()
    document.addEventListener('keydown', onDocumentKeydown, true)
    document.addEventListener('keydown', onDocumentEscape)
    document.addEventListener('click', onDocClick, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('pagehide', saveCurrentWorkspace)
    // 重新连接容器尺寸观察器（页面缓存切回时）
    if (!panelObserver && panelRef.value) {
        panelObserver = new ResizeObserver(updateBrowserMaxWidth)
        panelObserver.observe(panelRef.value)
    }
    updateBrowserMaxWidth()
    // 切回页签：重建主题监听并刷新 HTML 预览 iframe（切走期间的主题变化在此收敛）
    initHtmlThemeObserver()
    refreshHtmlPreviewTheme()
    // 页面缓存切换回：恢复当前激活编辑器的滚动位置
    if (activePath.value) {
        void restoreScrollPosition(activePath.value)
    }
    void restoreTaskWorkspace()
    handleWorkspaceCommand()
})

watch(() => [route.query.tab, route.query.draft], handleWorkspaceCommand)
watch(
    () => openFiles.value.map(({ path, name }) => ({ path, name })),
    (files) => {
        searchableWorkspaceTabs.value = files
    }
)

// 自动保存开关变化时启停 5 分钟定时保存（失焦保存由 blur 监听驱动）
watch(autoSaveEnabled, (enabled) => {
    tabs.setAutoSaveTimer(enabled)
})

// 切换标签后把当前查找关键字重新应用到新激活的文件（搜索栏打开时保持跨标签一致）
watch(activePath, () => {
    void applySearchToActive()
})

/**
 * 把当前查找关键字应用到激活文件（切换标签 / 编辑器就绪后调用）
 *
 * 新打开的文件编辑器可能滞后若干 tick 才挂载完成（需等待加载），
 * 此处重试到编辑器就绪为止；预览模式走 DOM 高亮。
 */
async function applySearchToActive(retry = 0): Promise<void> {
    if (!editorSearchOpen.value || activeFile.value?.external) return
    await nextTick()
    if (!editorSearchOpen.value || activeFile.value?.external) return
    const text = editorFindText.value
    // HTML 预览（iframe 独立页面）不参与 DOM 高亮查找
    if (isPreviewActive()) {
        if (!activeFile.value?.isHtml) {
            markdownSearchIn(text)
        }
        return
    }
    const editor = currentEditor()
    if (!editor) {
        // 编辑器尚未挂载（文件加载中）：稍后重试（最多约 1 秒）
        if (retry < 20) {
            setTimeout(() => void applySearchToActive(retry + 1), 50)
        }
        return
    }
    if (text) {
        editor.applyFind(text)
    } else {
        editor.clearSearch()
    }
    editorMatchInfo.value = editor.getMatchInfo()
}

// 切换预览 / 编辑模式后重应用搜索（CodeMirror 实例随 v-if 销毁重建，搜索状态需重新设置）
watch(
    () => activeFile.value?.mode,
    async () => {
        if (!editorSearchOpen.value || !editorFindText.value) return
        if (isPreviewActive()) {
            // HTML 预览（iframe 独立页面）不参与 DOM 高亮查找
            if (activeFile.value?.isHtml) {
                return
            }
            // 预览模式：等 markdown-body 挂载完成后再应用 DOM 高亮
            requestAnimationFrame(() => {
                if (isPreviewActive()) {
                    markdownSearchIn(editorFindText.value)
                }
            })
            return
        }
        // 编辑模式：等 FileEditor 重建完成后重新设置 CodeMirror 搜索
        await nextTick()
        await nextTick()
        const editor = currentEditor()
        if (editor) {
            editor.applyFind(editorFindText.value)
            editorMatchInfo.value = editor.getMatchInfo()
        }
    }
)

watch([() => route.fullPath, workspaceReady, routeTargetsReady], () => void handleRouteTarget())

// 编辑器查找关键字输入时防抖应用到当前编辑器 / Markdown 预览（空串时清空搜索状态）
watch(editorFindText, (text) => {
    if (editorSearchTimer) {
        clearTimeout(editorSearchTimer)
        editorSearchTimer = null
    }
    editorSearchTimer = setTimeout(() => {
        editorSearchTimer = null
        // Markdown 预览模式：DOM 高亮搜索
        if (isPreviewActive()) {
            markdownSearchIn(text)
            return
        }
        const editor = currentEditor()
        if (!editor) return
        if (text) {
            editor.applyFind(text)
        } else {
            editor.clearSearch()
        }
        editorMatchInfo.value = editor.getMatchInfo()
    }, 250)
})

// 切换页签时移除全局监听（含拖拽监听），避免缓存期间监听器滞留；
// 同时保存全部编辑器滚动位置，页面缓存切换回后恢复
onDeactivated(() => {
    void closeBreadcrumb()
    if (taskWorkspace.value && !restoringWorkspace) saveWorkspaceContext(taskWorkspace.value)
    workspaceActive = false
    routeTargetsReady.value = false
    activationVersion++
    cancelFileSelection()
    tabs.saveAllScrollPositions()
    browser.cancelResize()
    panes.cancelResize()
    closeEditorSearch()
    tabs.pauseFileActivity()
    document.removeEventListener('keydown', onDocumentKeydown, true)
    document.removeEventListener('keydown', onDocumentEscape)
    document.removeEventListener('click', onDocClick, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('pagehide', saveCurrentWorkspace)
    panelObserver?.disconnect()
    panelObserver = null
    // 页面缓存切走：断开 HTML 预览滚动条主题监听（切回时重建并补刷）
    htmlThemeObserver?.disconnect()
    htmlThemeObserver = null
})

// ---------- 会话持久化（重启后恢复原样） ----------

/** 文件页会话持久化键（重启后恢复打开标签 / 展开目录 / 面板状态） */
const FILE_SESSION_KEY = 'corex-file-session'
/** 恢复标签上限（防会话异常导致恢复大量文件拖垮启动） */
const RESTORE_TABS_MAX = 20
/** 保存展开目录上限（超大树不再记录全部展开） */
const RESTORE_EXPANDED_MAX = 200

/** 文件页会话快照（localStorage 持久化，重启恢复用） */
interface FileSession {
    /** 打开的普通文件标签（不含临时文件）与模式 */
    tabs: Array<{ path: string; mode: 'edit' | 'preview'; external?: boolean }>
    /** 激活标签路径 */
    activePath: string | null
    /** 目录树已展开的目录路径 */
    expanded: string[]
    /** 选中目录 */
    selectedDir: string
    /** 目录面板宽度 */
    browserWidth: number
    /** 目录面板是否收起 */
    browserCollapsed: boolean
    /** 沉浸模式 */
    /** 编辑器窗格布局快照（拖动拆分出的多窗格结构；单窗格时为空/缺省） */
    layout?: SerializedNode
}

/**
 * 收集目录树中已展开的目录路径（会话保存用：仅统计已加载子节点的目录，
 * 未展开过的不预加载）
 *
 * @returns 展开目录路径列表
 */
function collectExpandedDirs(): string[] {
    const result: string[] = []
    const walk = (node: TreeNode): void => {
        if (!node.entry.is_dir) return
        if (node.expanded && node.children !== null) {
            result.push(node.entry.path)
        }
        for (const child of node.children ?? []) {
            walk(child)
        }
    }
    if (rootNode.value) walk(rootNode.value)
    return result.slice(0, RESTORE_EXPANDED_MAX)
}

/** 会话快照的响应式签名（变化时持久化；避免对整个树 deep watch） */
const fileSessionSignature = computed(() =>
    JSON.stringify({
        tabs: openFiles.value
            .filter((file) => !file.temp)
            .map((file) => ({
                path: file.path,
                mode: file.mode,
                external: file.external || undefined
            })),
        activePath: activePath.value,
        expanded: collectExpandedDirs(),
        selectedDir: globalSelectedDir.value,
        browserWidth: browserWidth.value,
        browserCollapsed: browserCollapsed.value,
        // 临时文件不持久化，窗格布局同样过滤（恢复时文件池里没有这些路径）
        layout: panes.serialize((path) => !openFiles.value.find((file) => file.path === path)?.temp)
    })
)

/** 任务外脏标签关闭确认期间不改写任务快照。 */
let pendingWorkspaceConfirm = 0

watch(closeConfirm, (current) => {
    if (current || !pendingWorkspaceConfirm) return
    const request = pendingWorkspaceConfirm
    pendingWorkspaceConfirm = 0
    const context = taskWorkspace.value
    if (context?.requestId === request && workspaceActive && !restoringWorkspace) {
        saveWorkspaceContext(context)
    }
})

/** 保存当前任务目录内的普通文件，不覆盖未保存的编辑内容。 */
function saveWorkspaceContext(
    context: TaskWorkspaceContext,
    selectedPath: string | null = activePath.value
): void {
    if (
        !workspaceReady.value ||
        context.root !== dataRoot.value ||
        context.requestId !== processedWorkspace ||
        context.requestId === pendingWorkspaceConfirm
    )
        return
    tabs.saveAllScrollPositions()
    const files = openFiles.value
        .filter(
            (file) => !file.temp && !file.loading && isWithinDirectory(file.path, context.directory)
        )
        .map((file) => ({
            path: file.path,
            mode: file.mode,
            scrollTop:
                file.mode === 'preview' && file.isMarkdown
                    ? md.getReadingPosition(file.path)
                    : file.scrollTop,
            external: file.external || undefined
        }))
    if (!saveTaskWorkspace(context, files, selectedPath)) {
        showToast('任务工作现场保存失败，请检查本地存储', 'error')
    }
}

/** 窗口关闭或重载前保存最后的标签和滚动位置，不等待防抖。 */
function saveCurrentWorkspace(): void {
    if (taskWorkspace.value && workspaceActive && !restoringWorkspace) {
        saveWorkspaceContext(taskWorkspace.value)
    }
}

/**
 * 恢复文件标签，提示标签先核对磁盘上当前的文件类型。
 *
 * @param item 会话中的文件路径和类型
 * @author xiangwei
 */
async function restoreSessionTab(item: { path: string; external?: boolean }): Promise<void> {
    if (item.external) {
        const entries = await callApi(
            () => desktopApi.file.list(parentDir(item.path)),
            '恢复文件失败'
        )
        const entry = entries?.find(
            (candidate) => candidate.path === item.path && !candidate.is_dir
        )
        if (entry) await openEntry(entry)
        return
    }
    await openTab({
        name: baseName(item.path),
        path: item.path,
        is_dir: false,
        is_text: true,
        size: 0,
        mtime: ''
    })
}

/**
 * 恢复任务文件现场，关闭任务外干净标签并确认未保存的修改。
 * @author xiangwei
 */
async function restoreTaskWorkspace(): Promise<void> {
    const context = taskWorkspace.value
    if (!context || !workspaceActive || !workspaceReady.value || route.path !== '/files') return
    if (
        context.requestId === processedWorkspace ||
        restoringWorkspace !== 0 ||
        context.root !== dataRoot.value
    )
        return
    browserCollapsed.value = false
    const outside = openFiles.value.filter(
        (file) => !isWithinDirectory(file.path, context.directory)
    )
    const dirty = outside.filter(isDirty)
    outside.filter((file) => !isDirty(file)).forEach((file) => doClose(file.path))
    if (dirty.length && !closeConfirm.value) {
        pendingWorkspaceConfirm = context.requestId
        closeConfirm.value = {
            type: 'all',
            path: null,
            title: '关闭任务外文件',
            message: `${dirty.length} 个任务外文件有未保存的修改，关闭后修改将丢失。取消可保留这些文件。`,
            scopePaths: dirty.map((file) => file.path)
        }
    } else if (dirty.length) {
        showToast('任务外未保存的文件已保留，请处理当前确认后手动关闭', 'info')
    }
    const snapshot = context.restore ? findTaskWorkspace(context) : null
    if (!snapshot) {
        processedWorkspace = context.requestId
        return
    }
    restoringWorkspace = context.requestId
    let missing = 0
    const positions = new Map<OpenFile, number>()
    try {
        for (const item of snapshot.tabs) {
            if (taskWorkspace.value?.requestId !== context.requestId || !workspaceActive) return
            if (!isWithinDirectory(item.path, context.directory)) continue
            const existing = openFiles.value.find((file) => file.path === item.path)
            if (!existing) {
                await restoreSessionTab(item)
            }
            if (taskWorkspace.value?.requestId !== context.requestId || !workspaceActive) return
            const file = openFiles.value.find((entry) => entry.path === item.path)
            if (!file) {
                missing++
                continue
            }
            if (!existing || (coldRestoredTabs.delete(item.path) && !isDirty(file))) {
                file.mode =
                    item.mode === 'preview' && (file.isMarkdown || file.isHtml) ? 'preview' : 'edit'
                positions.set(file, item.scrollTop)
            }
        }
        if (
            snapshot.activePath &&
            openFiles.value.some((file) => file.path === snapshot.activePath)
        ) {
            activePath.value = snapshot.activePath
        }
        // 打开后续标签会记录前一个编辑器的当前滚动值，需等切换完成再应用现场坐标。
        await nextTick()
        if (taskWorkspace.value?.requestId !== context.requestId || !workspaceActive) return
        for (const [file, top] of positions) {
            if (file.mode === 'preview' && file.isMarkdown)
                md.restoreReadingPosition(file.path, top)
            else file.scrollTop = top
        }
        if (activePath.value) await restoreScrollPosition(activePath.value)
        if (taskWorkspace.value?.requestId !== context.requestId || !workspaceActive) return
        processedWorkspace = context.requestId
        if (missing) showToast(`${missing} 个任务文件未能恢复，请检查文件是否存在`, 'info')
    } finally {
        if (restoringWorkspace === context.requestId) {
            restoringWorkspace = 0
            if (workspaceActive && taskWorkspace.value?.requestId !== processedWorkspace)
                void restoreTaskWorkspace()
        }
    }
}

// 切换任务前先保存旧现场，再按需恢复新任务。
watch(
    taskWorkspace,
    (current, previous) => {
        if (workspaceTimer) clearTimeout(workspaceTimer)
        if (previous && workspaceActive && !restoringWorkspace) saveWorkspaceContext(previous)
        if (current?.directory !== previous?.directory) {
            clearFileSelection()
            itemMenu.value = null
            treeMenu.value = null
            if (workspaceActive && route.path === '/files') {
                if (!current) {
                    browserCollapsed.value = false
                    if (rootNode.value) rootNode.value.expanded = true
                }
                void refreshTree()
            }
        }
        if (current) void restoreTaskWorkspace()
    },
    { flush: 'sync' }
)

// 切换到任务外标签时，先记住刚离开的任务内文件。
watch(
    activePath,
    (_current, previous) => {
        const context = taskWorkspace.value
        if (
            context &&
            previous &&
            workspaceActive &&
            !restoringWorkspace &&
            isWithinDirectory(previous, context.directory)
        ) {
            saveWorkspaceContext(context, previous)
        }
    },
    { flush: 'sync' }
)

// 任务工作台变动后保存文件列表；恢复期间不覆盖已有快照。
watch(fileSessionSignature, () => {
    if (workspaceTimer) clearTimeout(workspaceTimer)
    const context = taskWorkspace.value
    if (!context || !workspaceActive || !workspaceReady.value || restoringWorkspace) return
    workspaceTimer = setTimeout(() => {
        workspaceTimer = null
        if (
            taskWorkspace.value?.requestId === context.requestId &&
            workspaceActive &&
            !restoringWorkspace
        ) {
            saveWorkspaceContext(context)
        }
    }, 500)
})

/** 会话保存防抖定时器 */
let sessionTimer: ReturnType<typeof setTimeout> | null = null

// 会话状态变化时持久化（防抖合并高频变化，如目录树多目录刷新）
watch(fileSessionSignature, () => {
    if (!workspaceReady.value) return
    if (sessionTimer) {
        clearTimeout(sessionTimer)
    }
    sessionTimer = setTimeout(() => {
        sessionTimer = null
        try {
            localStorage.setItem(FILE_SESSION_KEY, fileSessionSignature.value)
        } catch {
            // 本地存储不可用（隐私模式等）：仅会话内记忆
        }
    }, 300)
})

/**
 * 读取上次会话快照（损坏 / 缺失返回 null）
 *
 * @returns 会话快照（可空）
 */
function loadFileSession(): FileSession | null {
    try {
        const raw = localStorage.getItem(FILE_SESSION_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<FileSession>
        if (!Array.isArray(parsed.tabs)) return null
        return {
            tabs: parsed.tabs.slice(0, RESTORE_TABS_MAX),
            activePath: typeof parsed.activePath === 'string' ? parsed.activePath : null,
            expanded: Array.isArray(parsed.expanded)
                ? parsed.expanded.slice(0, RESTORE_EXPANDED_MAX)
                : [],
            selectedDir: typeof parsed.selectedDir === 'string' ? parsed.selectedDir : '',
            browserWidth: typeof parsed.browserWidth === 'number' ? parsed.browserWidth : 330,
            browserCollapsed:
                typeof parsed.browserCollapsed === 'boolean' ? parsed.browserCollapsed : false,
            // 布局快照结构校验交由 useEditorPanes.restore（deserialize 内部全量校验）
            layout: parsed.layout
        }
    } catch {
        // 本地存储损坏：按全新会话处理
        return null
    }
}

/**
 * 按路径查找目录树节点
 *
 * @param node 起始节点
 * @param path 目标路径
 * @returns 找到的节点（可空）
 */
function findTreeNode(node: TreeNode, path: string): TreeNode | undefined {
    if (node.entry.path === path) return node
    for (const child of node.children ?? []) {
        const hit = findTreeNode(child, path)
        if (hit) return hit
    }
    return undefined
}

/**
 * 恢复上次会话：面板状态 → 展开目录 → 打开标签 → 激活文件
 *
 * 未保存的编辑内容不恢复（重新从磁盘加载），临时文件标签不恢复。
 */
async function restoreFileSession(): Promise<void> {
    const session = loadFileSession()
    if (!session) return
    // 面板 / 沉浸状态直接恢复（宽度由容器校验回夹）
    browserWidth.value = session.browserWidth
    browserCollapsed.value = session.browserCollapsed
    const root = rootNode.value
    if (!root) return
    const sep = root.entry.path.includes('\\') ? '\\' : '/'
    if (session.selectedDir && session.selectedDir.startsWith(root.entry.path + sep)) {
        globalSelectedDir.value = session.selectedDir
    }
    // 恢复展开目录（按深度升序逐级懒加载；父级不存在时子级自然跳过）
    const targets = session.expanded
        .filter((p) => p.startsWith(root.entry.path + sep))
        .sort((a, b) => a.length - b.length)
    for (const dir of targets) {
        const node = findTreeNode(root, dir)
        if (!node?.entry.is_dir) continue
        node.expanded = true
        if (node.children === null) {
            await loadChildren(node)
        }
    }
    // 恢复打开的标签（普通文件；读取失败的文件自动跳过）
    for (const item of session.tabs) {
        const context = taskWorkspace.value
        if (context && !isWithinDirectory(item.path, context.directory)) continue
        if (openFiles.value.some((file) => file.path === item.path)) continue
        await restoreSessionTab(item)
        const file = openFiles.value.find((f) => f.path === item.path)
        if (file) coldRestoredTabs.add(item.path)
        if (file && item.mode === 'preview' && (file.isMarkdown || file.isHtml)) {
            file.mode = 'preview'
        }
    }
    // 恢复窗格布局：必须在标签恢复完成之后整树替换——恢复期 openTab 会把标签
    // 塞进「当前激活窗格」（当时还是单窗格），提前恢复布局会被这些写入污染
    if (session.layout) {
        panes.restore(session.layout, (path) => openFiles.value.some((file) => file.path === path))
    }
    // 激活上次的文件（不存在时回退第一个；窗格布局恢复后按所在窗格激活）
    const target = openFiles.value.find((f) => f.path === session.activePath)
    if (target) {
        activePath.value = target.path
    } else if (openFiles.value.length) {
        activePath.value = openFiles.value[0].path
    }
}

onUnmounted(() => {
    searchableWorkspaceTabs.value = []
    breadcrumbVersion++
    breadcrumbRequest++
    destroyGenieSurface(breadcrumbGenie)
    breadcrumbGenie = null
    if (workspaceTimer) clearTimeout(workspaceTimer)
    saveCurrentWorkspace()
    cancelFileSelection()
    browser.cancelResize()
    panes.cancelResize()
    closeEditorSearch()
    tabs.pauseFileActivity()
    md.dispose()
    document.removeEventListener('keydown', onDocumentKeydown, true)
    document.removeEventListener('keydown', onDocumentEscape)
    document.removeEventListener('click', onDocClick, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('pagehide', saveCurrentWorkspace)
    panelObserver?.disconnect()
    panelObserver = null
    htmlThemeObserver?.disconnect()
    htmlThemeObserver = null
})
</script>

<style scoped src="./file-view/editor.css"></style>
<style scoped src="./file-view/modals.css"></style>
