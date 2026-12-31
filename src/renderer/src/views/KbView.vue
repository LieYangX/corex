<!--
    知识库视图
    扫描文件管理根目录下的文本文件，手动勾选向量化（本地 ONNX 嵌入），
    支持语义检索（余弦相似度）与相似文件推荐，展示索引状态与统计概览。
-->
<template>
    <div class="view-inner">
        <PageHeader kicker="KNOWLEDGE" title="知识库" sub="保存工作资料，搜索时查原文" icon="kb">
            <!-- 自动维护状态徽标：开启时显示在页头操作区，悬停查看完整说明 -->
            <span
                v-if="autoMaintain"
                class="auto-banner"
                :title="`已开启自动维护：文件变更合并为${maintainIntervalText}，自动完成文档转换与向量化`"
            >
                <IconVectorPolygon class="auto-banner-icon" />
                已开启自动维护
            </span>
            <template v-if="view === 'files'">
                <button class="btn ghost" :disabled="fileLoading" @click="refresh">
                    <IconRefresh />
                    刷新
                </button>
                <button
                    class="btn ghost"
                    :disabled="actionablePaths.length === 0"
                    @click="toggleSelectAll"
                >
                    <IconSelectAll />
                    {{ allSelected ? '取消全选' : '全选' }}
                </button>
                <button
                    class="btn primary"
                    :disabled="vectorizing || rebuilding || clearing || selected.length === 0"
                    title="后台正在向量化时会自动排队"
                    @click="vectorizeSelected"
                >
                    <IconVectorPolygon />
                    {{ vectorizing ? '准备中…' : `准备搜索所选(${selected.length})` }}
                </button>
            </template>
            <template v-else-if="view === 'convert'">
                <button class="btn ghost" :disabled="convertLoading" @click="refreshConverts">
                    <IconRefresh />
                    刷新
                </button>
                <!-- 自动维护与手动转换并存，用户可立即处理选定文档。 -->
                <button
                    class="btn ghost"
                    :disabled="convertActionablePaths.length === 0 || converting"
                    @click="toggleConvertAll"
                >
                    <IconSelectAll />
                    {{ convertAllSelected ? '取消全选' : '全选' }}
                </button>
                <button
                    class="btn primary"
                    :disabled="converting || convertSelected.length === 0"
                    @click="runConvert"
                >
                    <IconFileExport />
                    {{ converting ? '转换中…' : `转换所选(${convertSelected.length})` }}
                </button>
            </template>
            <template v-else-if="view === 'skipped'">
                <button class="btn ghost" :disabled="skippedLoading" @click="refreshSkipped">
                    <IconRefresh />
                    刷新
                </button>
                <!-- 标记文件已不再自动处理：问题修好后可一键全部重试 -->
                <button
                    class="btn primary"
                    :disabled="
                        unskipping ||
                        vectorizing ||
                        rebuilding ||
                        clearing ||
                        skippedFiles.length === 0
                    "
                    title="清除全部跳过标记并重新尝试向量化"
                    @click="retrySkipped()"
                >
                    <IconRefresh />
                    {{ unskipping ? '处理中…' : `全部重新尝试(${skippedFiles.length})` }}
                </button>
            </template>
            <button
                class="btn ghost"
                :disabled="clearing || rebuilding || vectorizing"
                title="清理原文件已不存在的搜索索引"
                @click="cleanOrphansOpen = true"
            >
                <IconTrash />
                清理失效索引
            </button>
            <button
                class="btn ghost"
                title="功能说明"
                aria-label="功能说明"
                @click="helpOpen = true"
            >
                <IconInfo />
                怎么用
            </button>
        </PageHeader>

        <section class="usage-note">
            <div>
                <p>
                    把规范、需求和说明文档放进工作空间，搜索时找到原文，也可供接入的 AI 工具查阅。
                </p>
                <p class="usage-example">例如：输入“合同审批规则”，找到相关片段后打开原文核对。</p>
            </div>
            <button class="btn ghost" @click="router.push('/files')">前往工作空间添加资料</button>
        </section>

        <!-- 统计概览 -->
        <details v-if="stats" class="diagnostics-panel">
            <summary>
                索引与模型详情
                <span
                    >{{ stats.indexed }} 个文件已准备 ·
                    {{ stats.not_indexed + stats.stale }} 个待处理</span
                >
            </summary>
            <section class="stats-bar">
                <div class="stat-chip">
                    <span class="stat-num">{{ stats.file_total }}</span
                    >文件
                </div>
                <div class="stat-chip">
                    <span class="stat-num is-ok">{{ stats.indexed }}</span
                    >已准备搜索
                </div>
                <div class="stat-chip">
                    <span class="stat-num is-warn">{{ stats.stale }}</span
                    >待更新
                </div>
                <div class="stat-chip">
                    <span class="stat-num">{{ stats.not_indexed }}</span
                    >待准备
                </div>
                <!-- 已跳过：文件列表不展示这些文件，点击直接去「跳过文件」页查看原因与重试 -->
                <button
                    v-if="stats.skipped > 0"
                    class="stat-chip model-btn"
                    title="无法向量化的文件不在文件列表中展示，点击查看并重试"
                    @click="view = 'skipped'"
                >
                    <span class="stat-num is-warn">{{ stats.skipped }}</span
                    >已跳过
                </button>
                <div v-else class="stat-chip">
                    <span class="stat-num">{{ stats.skipped }}</span
                    >已跳过
                </div>
                <!-- 仅元信息：表格数据 / 超大文件只索引文件名与结构摘要，正文未入库 -->
                <div
                    v-if="stats.meta_only"
                    class="stat-chip"
                    title="表格数据与超大文件只索引文件名 / 表结构 / 章节标题，正文未入库（省内存且检索价值更高）"
                >
                    <span class="stat-num">{{ stats.meta_only }}</span
                    >仅名称与结构
                </div>
                <div class="stat-chip">
                    <span class="stat-num">{{ stats.vector_total }}</span
                    >向量块
                </div>
                <!-- 索引占用：向量 BLOB + 分块文本 + 父段文本，即知识库在数据库中的有效占用 -->
                <div class="stat-chip" :title="indexSizeTitle">
                    <span class="stat-num">{{ formatSize(stats.index_bytes) }}</span
                    >索引占用
                </div>
                <!-- 原文体积：知识库根目录下文本文件总大小（含未索引 / 仅元信息文件） -->
                <div
                    class="stat-chip"
                    title="知识库根目录下文本文件总大小（含未索引与仅索引元信息的文件），不是索引占用"
                >
                    <span class="stat-num">{{ formatSize(stats.source_bytes) }}</span
                    >原文体积
                </div>
                <!-- 模型状态入口：点击弹窗查看三个模型（嵌入 / 改写 / 重排）详情 -->
                <button
                    class="stat-chip model-chip model-btn"
                    title="点击查看三个本地模型（嵌入 / 改写 / 重排）的详情与状态"
                    @click="modelsOpen = true"
                >
                    <IconDatabaseSearch class="model-chip-icon" />
                    模型
                    <span
                        class="model-badge"
                        :class="{ ok: modelsReadyCount === modelDetails.length }"
                        >{{ modelsReadyText }}</span
                    >
                </button>
                <button
                    class="btn ghost tiny"
                    :disabled="rebuilding || vectorizing || clearing"
                    title="重新准备全部文件，现有搜索索引会被重建，原文不受影响"
                    @click="rebuildOpen = true"
                >
                    <IconRefresh />
                    {{ rebuilding ? '重建中…' : '重建索引' }}
                </button>
                <button
                    v-if="!autoMaintain"
                    class="btn ghost tiny danger-text"
                    :disabled="vectorizing || clearing || stats.indexed === 0"
                    @click="clearOpen = true"
                >
                    <IconBan />
                    清空索引
                </button>
            </section>
        </details>

        <!-- 语义检索 / 文件列表 / 文档转换：三 tab 切换 -->
        <div class="kb-tabs" data-segmented role="tablist" aria-label="知识库视图">
            <button
                class="kb-tab"
                :class="{ 'is-active': view === 'search' }"
                role="tab"
                :aria-selected="view === 'search'"
                @click="view = 'search'"
            >
                <IconBookSearch class="kb-tab-icon" />
                搜索
            </button>
            <button
                class="kb-tab"
                :class="{ 'is-active': view === 'files' }"
                role="tab"
                :aria-selected="view === 'files'"
                @click="view = 'files'"
            >
                <IconFileText class="kb-tab-icon" />
                文件列表
            </button>
            <button
                class="kb-tab"
                :class="{ 'is-active': view === 'convert' }"
                role="tab"
                :aria-selected="view === 'convert'"
                @click="view = 'convert'"
            >
                <IconFileExport class="kb-tab-icon" />
                文档转换
            </button>
            <button
                class="kb-tab"
                :class="{ 'is-active': view === 'skipped' }"
                role="tab"
                :aria-selected="view === 'skipped'"
                @click="view = 'skipped'"
            >
                <IconBan class="kb-tab-icon" />
                跳过文件
                <span v-if="stats?.skipped" class="kb-tab-count">{{ stats.skipped }}</span>
            </button>
        </div>

        <!-- 搜索面板 -->
        <div v-if="view === 'search'" class="kb-pane">
            <section class="search-bar">
                <!-- 搜索方式：智能检索走索引与模型；内容匹配直读原文（类 IDE Find in Files） -->
                <div class="filter-item">
                    <AppSelect
                        :model-value="searchKind"
                        :options="searchKindOptions"
                        :title="searchKindHints[searchKind]"
                        aria-label="搜索方式"
                        @update:model-value="(v) => (searchKind = v as KbSearchKind)"
                    />
                </div>
                <div class="search-wrap">
                    <IconBookSearch class="search-icon" />
                    <input
                        v-model="query"
                        class="field search-field"
                        type="text"
                        :placeholder="searchPlaceholder"
                        @input="scheduleSearch"
                        @keydown.enter="doSearch"
                    />
                    <IconVectorPolygon
                        v-if="searching || grepping || nameSearching"
                        class="search-spinner"
                    />
                </div>
            </section>

            <details v-if="searchKind === 'smart'" class="diagnostics-panel search-settings">
                <summary>高级检索选项</summary>
                <div class="search-options">
                    <label class="filter-item">
                        <span>检索模式</span>
                        <AppSelect
                            :model-value="searchMode"
                            :options="searchModeOptions"
                            :title="searchModeHints[searchMode]"
                            aria-label="检索模式"
                            @update:model-value="(v) => (searchMode = v as KbSearchMode)"
                        />
                    </label>
                    <label class="filter-item">
                        <span>显示方式</span>
                        <AppSelect
                            :model-value="displayMode"
                            :options="displayModeOptions"
                            :title="displayModeHints[displayMode]"
                            aria-label="显示方式"
                            @update:model-value="(v) => (displayMode = v as KbDisplayMode)"
                        />
                    </label>
                    <label class="diagnostics-toggle">
                        <input v-model="showSearchDiagnostics" type="checkbox" />
                        显示检索来源与排序分数
                    </label>
                </div>
            </details>

            <!-- 正则、大小写与全词选项仅用于支持这些参数的内容匹配接口。 -->
            <section v-if="searchKind === 'grep'" class="grep-options">
                <button
                    class="opt-chip"
                    :class="{ 'is-on': grepCaseSensitive }"
                    title="区分大小写（默认忽略大小写）"
                    @click="toggleGrepOption('caseSensitive')"
                >
                    Aa 区分大小写
                </button>
                <button
                    class="opt-chip"
                    :class="{ 'is-on': grepUseRegex }"
                    title="按正则表达式匹配（语法错误时提示原因）"
                    @click="toggleGrepOption('useRegex')"
                >
                    .* 正则
                </button>
                <button
                    class="opt-chip"
                    :class="{ 'is-on': grepWholeWord }"
                    title="全词匹配：英文按单词边界，中文等同子串"
                    @click="toggleGrepOption('wholeWord')"
                >
                    全词
                </button>
                <span class="grep-hint">
                    直读原文匹配，不经过向量索引：未索引 / 仅元信息 / 已跳过的文件同样能搜到
                </span>
            </section>
            <p v-else-if="searchKind === 'name'" class="grep-hint">
                按文件或目录名称匹配，忽略大小写，不读取文件内容。
            </p>

            <!-- 内容匹配结果（直读原文：文件分组 + 行号 + 行内高亮，不经过向量索引） -->
            <section
                v-if="searchKind === 'grep' && grepResult && grepResult.files.length"
                class="result-panel"
            >
                <div class="result-head">
                    <span class="result-title">内容匹配</span>
                    <span class="result-count"
                        >{{ grepResult.file_count }} 文件 ·
                        {{ grepResult.match_count }} 处命中</span
                    >
                    <span
                        class="badge match-badge grep-mode-badge"
                        title="直接扫描原文匹配，不经过向量索引：零模型加载、零索引依赖，结果永远与磁盘内容一致"
                        >直读原文</span
                    >
                    <span
                        v-if="grepResult.truncated"
                        class="badge match-badge degraded-badge"
                        title="命中或扫描量达到上限，结果不完整；建议加长关键字或改用正则缩小范围"
                        >已达上限</span
                    >
                    <span v-if="grepResult.skipped_large" class="grep-scan-meta">
                        跳过 {{ grepResult.skipped_large }} 个超 4MB 文件
                    </span>
                    <span class="grep-scan-meta">{{ grepScanText }}</span>
                </div>
                <KbGrepResultView :files="grepResult.files" @open="openPath" />
            </section>

            <!-- 文件名匹配结果（file.search：与全局搜索弹窗同一接口） -->
            <section v-else-if="searchKind === 'name' && nameResults.length" class="result-panel">
                <div class="result-head">
                    <span class="result-title">文件名匹配</span>
                    <span class="result-count">{{ nameResults.length }} 个条目</span>
                    <span
                        class="badge match-badge grep-mode-badge"
                        title="按名称匹配文件与目录，不读文件内容、不走向量索引"
                        >仅名称</span
                    >
                </div>
                <FileEntryList :entries="nameResults" @open="openNameResult" />
            </section>

            <!-- 内容检索结果（片段，按显示方式渲染） -->
            <section
                v-else-if="searchKind === 'smart' && displayMode === 'content' && resultHits.length"
                class="result-panel"
            >
                <div class="result-head">
                    <span class="result-title">检索结果（内容）</span>
                    <span class="result-count">Top {{ resultHits.length }}</span>
                    <!-- RAG 元信息：改写来源 / 重排降级 / 缓存命中 -->
                    <span
                        v-if="showSearchDiagnostics && rewriteMeta && rewriteMeta.source !== 'raw'"
                        class="badge match-badge rewrite-badge"
                        :title="rewriteBadgeTitle"
                        >已改写（{{ rewriteMeta.source === 'model' ? '模型' : '规则' }}）</span
                    >
                    <span
                        v-if="showSearchDiagnostics && rerankMeta && rerankMeta.enabled"
                        class="badge match-badge rerank-badge is-on"
                        :title="rerankBadgeTitle"
                        >智能检索</span
                    >
                    <span
                        v-if="showSearchDiagnostics && rerankMeta && !rerankMeta.enabled"
                        class="badge match-badge rerank-badge"
                        :title="rerankBadgeTitle"
                        >未使用智能检索</span
                    >
                    <span
                        v-if="showSearchDiagnostics && cacheMeta?.hit"
                        class="badge match-badge cache-badge"
                        :title="
                            cacheMeta.semantic
                                ? '近似问句命中语义缓存（换说法问同一问题直接返回，零计算）'
                                : '本次结果来自检索结果缓存（相同检索在 15 分钟内直接命中，零计算）'
                        "
                        >{{ cacheMeta.semantic ? '近似命中' : '缓存命中' }}</span
                    >
                    <span
                        v-if="degradedList.length"
                        class="badge match-badge degraded-badge"
                        :title="'检索链路降级：' + degradedList.join('、') + '（结果可能不完整）'"
                        >降级</span
                    >
                </div>
                <TransitionGroup name="list" tag="ul" class="hit-list">
                    <li
                        v-for="(hit, index) in resultHits"
                        :key="hit.file_path + hit.chunk_index"
                        class="hit-card card-hover"
                        :style="{ '--item-delay': `${index * 60}ms` }"
                    >
                        <div class="hit-top">
                            <!-- 相关度百分比（语义为余弦相似度，关键词 / 混合为归一化相关度） -->
                            <span
                                v-if="showSearchDiagnostics"
                                class="badge score-badge"
                                :title="scoreBadgeTitle(hit)"
                            >
                                相关度分 {{ (hit.score * 100).toFixed(0) }}
                            </span>
                            <span
                                v-if="showSearchDiagnostics && hit.meta_hit"
                                class="badge match-badge meta-badge"
                                title="由文件元信息（文件名 / 路径 / 目录）召回，展示该文件最相关的正文块"
                                >元信息</span
                            >
                            <span
                                v-if="
                                    showSearchDiagnostics &&
                                    searchMode === 'hybrid' &&
                                    hit.match_type
                                "
                                class="badge match-badge"
                                :class="'match-' + hit.match_type"
                                :title="matchHint(hit.match_type)"
                                >{{ matchLabel(hit.match_type) }}</span
                            >
                            <span class="hit-detail">{{ hit.file_path }}</span>
                            <button
                                class="btn ghost tiny hit-open"
                                title="在工作空间中打开原文"
                                @click="openPath(hit.file_path)"
                            >
                                <IconOpenInNew />
                                打开
                            </button>
                            <button
                                class="btn ghost tiny hit-skip"
                                title="标记该结果与查询无关（负反馈，降低此类内容的排序权重）"
                                @click="markUnhelpful(hit.file_path)"
                            >
                                无帮助
                            </button>
                        </div>
                        <div class="hit-text-wrap">
                            <p class="hit-text">{{ hit.chunk_text }}</p>
                        </div>
                    </li>
                </TransitionGroup>
            </section>

            <!-- 文件检索结果（文件 + 路径） -->
            <section
                v-else-if="searchKind === 'smart' && displayMode === 'file' && fileHits.length"
                class="result-panel"
            >
                <div class="result-head">
                    <span class="result-title">检索结果（文件）</span>
                    <span class="result-count">Top {{ fileHits.length }}</span>
                    <!-- RAG 元信息：改写来源 / 重排降级 / 缓存命中 -->
                    <span
                        v-if="showSearchDiagnostics && rewriteMeta && rewriteMeta.source !== 'raw'"
                        class="badge match-badge rewrite-badge"
                        :title="rewriteBadgeTitle"
                        >已改写（{{ rewriteMeta.source === 'model' ? '模型' : '规则' }}）</span
                    >
                    <span
                        v-if="showSearchDiagnostics && rerankMeta && rerankMeta.enabled"
                        class="badge match-badge rerank-badge is-on"
                        :title="rerankBadgeTitle"
                        >智能检索</span
                    >
                    <span
                        v-if="showSearchDiagnostics && rerankMeta && !rerankMeta.enabled"
                        class="badge match-badge rerank-badge"
                        :title="rerankBadgeTitle"
                        >未使用智能检索</span
                    >
                    <span
                        v-if="showSearchDiagnostics && cacheMeta?.hit"
                        class="badge match-badge cache-badge"
                        :title="
                            cacheMeta.semantic
                                ? '近似问句命中语义缓存（换说法问同一问题直接返回，零计算）'
                                : '本次结果来自检索结果缓存（相同检索在 15 分钟内直接命中，零计算）'
                        "
                        >{{ cacheMeta.semantic ? '近似命中' : '缓存命中' }}</span
                    >
                    <span
                        v-if="degradedList.length"
                        class="badge match-badge degraded-badge"
                        :title="'检索链路降级：' + degradedList.join('、') + '（结果可能不完整）'"
                        >降级</span
                    >
                </div>
                <TransitionGroup name="list" tag="ul" class="hit-list">
                    <li
                        v-for="(hit, index) in fileHits"
                        :key="hit.file_path"
                        class="hit-card card-hover"
                        :style="{ '--item-delay': `${index * 60}ms` }"
                    >
                        <div class="hit-top">
                            <span
                                v-if="showSearchDiagnostics"
                                class="badge score-badge"
                                :title="scoreBadgeTitle(hit)"
                            >
                                相关度分 {{ (hit.score * 100).toFixed(0) }}
                            </span>
                            <span
                                v-if="showSearchDiagnostics && hit.meta_hit"
                                class="badge match-badge meta-badge"
                                title="由文件元信息（文件名 / 路径 / 目录）召回"
                                >元信息</span
                            >
                            <span
                                v-if="
                                    showSearchDiagnostics &&
                                    searchMode === 'hybrid' &&
                                    hit.match_type
                                "
                                class="badge match-badge"
                                :class="'match-' + hit.match_type"
                                :title="matchHint(hit.match_type)"
                                >{{ matchLabel(hit.match_type) }}</span
                            >
                            <span class="hit-file">{{ hit.file_name }}</span>
                            <span class="hit-detail">{{ hit.file_path }}</span>
                            <span v-if="hit.preview" class="hit-preview">{{ hit.preview }}</span>
                            <button
                                class="btn ghost tiny hit-open"
                                title="在工作空间中打开原文"
                                @click="openPath(hit.file_path)"
                            >
                                <IconOpenInNew />
                                打开
                            </button>
                            <button
                                class="btn ghost tiny hit-skip"
                                title="标记该结果与查询无关（负反馈，降低此类内容的排序权重）"
                                @click="markUnhelpful(hit.file_path)"
                            >
                                无帮助
                            </button>
                        </div>
                    </li>
                </TransitionGroup>
            </section>

            <!-- 搜索状态空态：加载中、失败、无结果分别说明下一步 -->
            <div v-else class="empty-wrap">
                <p v-if="searching || grepping || nameSearching" class="panel-hint">搜索中…</p>
                <template v-else-if="searchError">
                    <EmptyState rail title="搜索失败" sub="没有拿到本次结果，请重试。" />
                    <button class="btn ghost retry-search" @click="doSearch">重试</button>
                </template>
                <EmptyState v-else rail :title="emptyTitle" :sub="emptySub" />
            </div>
        </div>

        <!-- 文件列表面板 -->
        <div v-else-if="view === 'files'" class="kb-pane">
            <TransitionGroup v-if="files.length" name="list" tag="section" class="file-list">
                <article
                    v-for="(file, index) in files"
                    :key="file.path"
                    class="file-card card-hover"
                    :class="{ 'is-selected': selected.includes(file.path) }"
                    :style="{ '--item-delay': itemDelay(index) }"
                >
                    <!-- 已索引 / 已跳过文件不参与手动向量化，禁止勾选 -->
                    <input
                        type="checkbox"
                        class="file-checkbox"
                        :checked="selected.includes(file.path)"
                        :disabled="file.status === 'indexed' || file.status === 'skipped'"
                        @change="toggleSelect(file)"
                    />
                    <div class="file-main" @click="toggleSelect(file)">
                        <div class="file-title-row">
                            <span class="file-name">{{ file.name }}</span>
                            <span
                                class="badge"
                                :class="`kb-${file.status}`"
                                :title="file.status === 'skipped' ? file.skip_reason : ''"
                                >{{ statusLabel(file.status) }}</span
                            >
                            <!-- 仅元信息：表格数据 / 超大文件只索引元信息与结构摘要 -->
                            <span
                                v-if="file.status === 'indexed' && file.index_mode === 'meta'"
                                class="badge kb-meta"
                                title="表格数据 / 超大文件：只索引文件名与表结构 / 章节标题，正文未入库（可用文件名或字段名检索到）"
                                >仅名称与结构</span
                            >
                        </div>
                        <div class="file-meta">
                            <span>{{ formatSize(file.size) }}</span>
                            <span v-if="file.chunk_count" class="meta-chunks"
                                >{{ file.chunk_count }} 块</span
                            >
                        </div>
                    </div>
                    <footer class="file-actions" @click.stop>
                        <!-- 已索引 / 已跳过文件不显示向量化按钮 -->
                        <button
                            v-if="file.status !== 'indexed' && file.status !== 'skipped'"
                            class="btn ghost tiny"
                            :disabled="vectorizing || rebuilding || clearing"
                            title="后台正在向量化时会自动排队"
                            @click="vectorizeOne(file)"
                        >
                            <IconVectorPolygon />
                            准备搜索
                        </button>
                        <button
                            class="btn ghost tiny"
                            :disabled="
                                file.status === 'not_indexed' ||
                                file.status === 'skipped' ||
                                comparing === file.path
                            "
                            @click="findSimilar(file)"
                        >
                            <IconDatabaseSearch />
                            {{ comparing === file.path ? '分析中…' : '相似' }}
                        </button>
                        <button
                            v-if="
                                !autoMaintain &&
                                file.status !== 'not_indexed' &&
                                file.status !== 'skipped'
                            "
                            class="btn ghost tiny"
                            title="删除该文件的向量索引"
                            @click="clearOne(file)"
                        >
                            <IconBan />
                            取消索引
                        </button>
                    </footer>
                </article>
            </TransitionGroup>

            <!-- 滚动分页：哨兵进入视口自动加载下一页，按钮兜底（键盘操作 / 观察器不可用） -->
            <div v-if="files.length" :ref="bindFilesSentinel" class="list-foot">
                <button
                    v-if="fileHasMore"
                    class="btn ghost"
                    :disabled="fileLoadingMore"
                    @click="loadMoreFiles"
                >
                    {{ fileLoadingMore ? '加载中…' : `加载更多（${files.length}/${fileTotal}）` }}
                </button>
                <span v-else class="list-end">
                    已全部加载 {{ fileTotal }} 个文件<template v-if="stats?.skipped"
                        >（另有 {{ stats.skipped }} 个已跳过文件，见「跳过文件」页）</template
                    >
                </span>
            </div>

            <!-- 文件空状态 -->
            <div v-else class="empty-wrap">
                <p v-if="fileLoading" class="loading-hint">扫描中…</p>
                <EmptyState
                    v-else-if="fileLoaded"
                    rail
                    title="还没扫描到文本文件"
                    :sub="
                        autoMaintain
                            ? '在工作空间中添加文本资料后，后台会自动准备搜索。'
                            : '在工作空间中添加文本资料，再回到这里选择文件并点击“准备搜索所选”。'
                    "
                />
            </div>
        </div>

        <!-- 文档转换面板：扫描 .doc / .docx / .xls / .xlsx → 勾选批量转 Markdown -->
        <div v-else-if="view === 'convert'" class="kb-pane">
            <TransitionGroup v-if="convertFiles.length" name="list" tag="section" class="file-list">
                <article
                    v-for="(conv, index) in convertFiles"
                    :key="conv.path"
                    class="file-card card-hover"
                    :class="{ 'is-selected': convertSelected.includes(conv.path) }"
                    :style="{ '--item-delay': itemDelay(index) }"
                >
                    <input
                        type="checkbox"
                        class="file-checkbox"
                        :checked="convertSelected.includes(conv.path)"
                        :disabled="converting || conv.status === 'converted'"
                        :aria-label="`选择转换文档：${conv.name}`"
                        @change="toggleConvert(conv)"
                    />
                    <div class="file-main" @click="toggleConvert(conv)">
                        <div class="file-title-row">
                            <span class="file-name">{{ conv.name }}</span>
                            <span
                                class="badge"
                                :class="convertBadgeClass(conv.status)"
                                :title="convertBadgeTitle(conv)"
                                >{{ convertStatusLabel(conv.status) }}</span
                            >
                        </div>
                        <div class="file-meta">
                            <span>{{ formatSize(conv.size) }}</span>
                            <span class="meta-chunks">{{ conv.source_ext }}</span>
                            <span
                                v-if="conv.status !== 'not_converted' && conv.status !== 'failed'"
                                class="meta-chunks"
                                :title="conv.md_path"
                                >→ .md</span
                            >
                        </div>
                        <!-- 转换失败原因：自动维护不再重试，勾选后可手动重试 -->
                        <p
                            v-if="conv.status === 'failed'"
                            class="convert-error"
                            :title="conv.error"
                        >
                            {{ conv.error || '转换失败（原因未记录）' }}
                        </p>
                    </div>
                    <!-- 失败项单独提供重试入口（自动维护不重试，用户随时可手动触发） -->
                    <footer v-if="conv.status === 'failed'" class="file-actions" @click.stop>
                        <button
                            class="btn ghost tiny"
                            :disabled="converting"
                            title="重新尝试转换该文档"
                            @click="retryConvert(conv)"
                        >
                            <IconRefresh />
                            重试
                        </button>
                    </footer>
                </article>
            </TransitionGroup>

            <!-- 滚动分页：哨兵进入视口自动加载下一页 -->
            <div v-if="convertFiles.length" :ref="bindConvertSentinel" class="list-foot">
                <button
                    v-if="convertHasMore"
                    class="btn ghost"
                    :disabled="convertLoadingMore"
                    @click="loadMoreConverts"
                >
                    {{
                        convertLoadingMore
                            ? '加载中…'
                            : `加载更多（${convertFiles.length}/${convertTotal}）`
                    }}
                </button>
                <span v-else class="list-end">已全部加载 {{ convertTotal }} 个文档</span>
            </div>

            <div v-else class="empty-wrap">
                <p v-if="convertLoading" class="loading-hint">扫描中…</p>
                <EmptyState
                    v-else-if="convertLoaded"
                    rail
                    title="还没有可转换的文档"
                    sub="把 .doc / .docx / .xls / .xlsx 文件放入工作空间目录，再回到此处选择并转换。"
                />
            </div>
        </div>

        <!-- 跳过文件面板：向量化失败的文件，自动维护不再重复处理 -->
        <div v-else-if="view === 'skipped'" class="kb-pane">
            <section v-if="skippedFiles.length" class="file-list">
                <article v-for="item in skippedFiles" :key="item.path" class="file-card card-hover">
                    <div class="file-main" @click="openPath(item.path)">
                        <div class="file-title-row">
                            <span class="file-name">{{ item.name }}</span>
                            <span class="badge kb-skipped">已跳过</span>
                        </div>
                        <div class="file-meta">
                            <span>{{ formatSize(item.size) }}</span>
                        </div>
                        <p class="skip-reason" :title="item.reason">{{ item.reason }}</p>
                    </div>
                    <footer class="file-actions" @click.stop>
                        <button
                            class="btn ghost tiny"
                            :disabled="unskipping || vectorizing || rebuilding || clearing"
                            title="重新尝试向量化该文件（仍失败会再次标记）"
                            @click="retrySkipped([item.path])"
                        >
                            <IconRefresh />
                            重新尝试
                        </button>
                        <button class="btn ghost tiny" @click="openPath(item.path)">
                            <IconOpenInNew />
                            打开
                        </button>
                    </footer>
                </article>
            </section>

            <div v-else class="empty-wrap">
                <p v-if="skippedLoading" class="loading-hint">读取中…</p>
                <EmptyState
                    v-else-if="skippedLoaded"
                    rail
                    title="没有被跳过的文件"
                    sub="向量化时报错的文件会记录在此，自动维护不再重复处理；这些文件不出现在「文件列表」中。"
                />
            </div>
        </div>

        <!-- 功能说明弹窗 -->
        <Modal v-if="helpOpen" title="知识库功能说明" @close="helpOpen = false">
            <div class="usage-copy">
                <p>知识库保存你维护的工作资料，帮助你和接入的 AI 工具找到回答依据。</p>
                <p>
                    先在工作空间放入资料，再回到这里搜索。例如：输入“合同审批规则”，点击结果打开原文。
                </p>
                <p>
                    “智能检索”适合用一句话提问；记得准确词语时选“内容匹配”；只记得文件名时选“文件名匹配”。
                </p>
            </div>
            <details class="diagnostics-panel">
                <summary>处理原理与维护说明</summary>
                <!-- 运行机制：数据进入 → 检索流水线 → AI 使用 -->
                <MechanismBlock
                    :steps="mechSteps"
                    tip="文档放进文件目录即进入知识库，AI 工作中自动检索取依据"
                />
                <div class="help-list">
                    <div v-for="item in helps" :key="item.title" class="help-item">
                        <span class="help-ico">
                            <component :is="item.icon" class="help-ico-icon" />
                        </span>
                        <div class="help-text">
                            <p class="help-title">{{ item.title }}</p>
                            <p class="help-sub">{{ item.sub }}</p>
                        </div>
                    </div>
                </div>
            </details>
            <template #footer>
                <button class="btn primary" @click="helpOpen = false">知道了</button>
            </template>
        </Modal>

        <!-- 本地模型详情弹窗：嵌入 / 改写 / 重排三个模型的状态与描述 -->
        <Modal v-if="modelsOpen" title="本地模型" @close="modelsOpen = false">
            <div class="model-detail-list">
                <div
                    v-for="(model, index) in modelDetails"
                    :key="model.role"
                    class="model-detail-card"
                >
                    <div class="md-head">
                        <span class="md-role">{{ model.role }}</span>
                        <!-- 三态：启用就绪 / 已停用（智能检索关闭，模型不加载）/ 模型缺失 -->
                        <span
                            class="model-badge"
                            :class="{ ok: model.enabled, off: !model.enabled && model.ready }"
                            >{{
                                model.enabled ? '本地就绪' : model.ready ? '已停用' : '模型缺失'
                            }}</span
                        >
                    </div>
                    <div class="md-name">
                        <span class="mono">{{ model.name }}</span>
                        <template v-if="index === 0"> · {{ stats?.dimension }} 维</template>
                        <span class="md-size">体积 {{ model.size }}</span>
                    </div>
                    <p class="md-desc">{{ model.desc }}</p>
                    <div class="md-path mono" :title="model.path">{{ model.path }}</div>
                </div>
            </div>
            <template #footer>
                <button class="btn primary" @click="modelsOpen = false">知道了</button>
            </template>
        </Modal>

        <Modal v-if="cleanOrphansOpen" title="清理失效索引" @close="cleanOrphansOpen = false">
            <p class="confirm-text">
                只清理原文件已不存在的搜索索引。不会删除原文件，也不会清空仍有效的索引或 AI 记忆。
            </p>
            <template #footer>
                <button class="btn ghost" @click="cleanOrphansOpen = false">取消</button>
                <button class="btn danger" @click="confirmCleanOrphans">确认清理</button>
            </template>
        </Modal>

        <!-- 清空全部索引确认弹窗 -->
        <Modal v-if="clearOpen" title="清空索引" @close="clearOpen = false">
            <p class="confirm-text">
                确定清空搜索索引？原文会保留，智能检索需要重新准备文件后才能使用。内容匹配和文件名匹配不受影响。
            </p>
            <template #footer>
                <button class="btn ghost" @click="clearOpen = false">取消</button>
                <button class="btn danger" @click="confirmClearAll">清空</button>
            </template>
        </Modal>

        <!-- 重建索引确认弹窗：清空后按最新规则重新向量化（表格 / 超大文件降级为仅元信息） -->
        <Modal v-if="rebuildOpen" title="重建索引" @close="rebuildOpen = false">
            <p class="confirm-text">
                将清空全部向量索引，再按当前规则重新向量化所有文件：表格数据（csv / tsv / Excel
                产物）与超大文件只索引文件名与结构摘要，正文不再入库。
            </p>
            <p class="confirm-hint">
                用于修掉历史索引（旧规则下这些文件被全文向量化，既占内存又几乎没有检索价值）。文件较多时耗时较长，进度显示在右下角。
            </p>
            <template #footer>
                <button class="btn ghost" @click="rebuildOpen = false">取消</button>
                <button class="btn primary" @click="confirmRebuild">开始重建</button>
            </template>
        </Modal>

        <!-- 相似文件结果弹窗（点文件「相似」后展示） -->
        <Modal
            v-if="similarPanel"
            :title="`与「${similarPanel.targetName}」相似的文件`"
            @close="similarPanel = null"
        >
            <p class="similar-count">Top {{ similarPanel.results.length }}</p>
            <TransitionGroup name="list" tag="ul" class="similar-list">
                <li
                    v-for="(item, index) in similarPanel.results"
                    :key="item.path"
                    class="similar-item"
                    :style="{ '--item-delay': `${index * 50}ms` }"
                >
                    <span class="badge score-badge">{{ (item.score * 100).toFixed(1) }}%</span>
                    <span class="similar-name" :title="item.file_name">{{ item.file_name }}</span>
                    <span class="similar-path" :title="item.path">{{ item.path }}</span>
                    <button class="btn ghost tiny" @click="openPath(item.path)">
                        <IconOpenInNew />
                        打开
                    </button>
                </li>
            </TransitionGroup>
        </Modal>

        <!-- 回到顶部浮动按钮：内容出现滚动条并滚下一段距离后显示 -->
        <ScrollTopButton />
    </div>
</template>

<script setup lang="ts">
/**
 * 知识库视图：文件向量化 + 语义检索 + 相似文件
 */
import { computed, onActivated, onDeactivated, ref, watch, type ComponentPublicInstance } from 'vue'
import { useRouter } from 'vue-router'
import {
    KB_LIST_PAGE_SIZE,
    KB_MAINTAIN_INTERVAL_MIN,
    MAX_EDITABLE_FILE_SIZE
} from '@shared/constants'
import type {
    FileEntry,
    KbCacheMeta,
    KbConvertFile,
    KbConvertStatus,
    KbDisplayMode,
    KbFile,
    KbFileSearchHit,
    KbGrepResult,
    KbMatchType,
    KbRerankMeta,
    KbRewriteMeta,
    KbSearchHit,
    KbSearchMode,
    KbSimilarResult,
    KbSkippedFile,
    KbTrace,
    KbStats,
    KbFileStatus
} from '@shared/types'
import {
    IconBan,
    IconBookSearch,
    IconBrain,
    IconDatabaseSearch,
    IconFileExport,
    IconFileText,
    IconInfo,
    IconOpenInNew,
    IconRefresh,
    IconSelectAll,
    IconTrash,
    IconVectorPolygon
} from '../components/icons'
import MechanismBlock, { type MechanismStep } from '../components/MechanismBlock.vue'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import ScrollTopButton from '../components/ScrollTopButton.vue'
import Modal from '../components/Modal.vue'
import AppSelect from '../components/AppSelect.vue'
import type { AppSelectOption } from '../components/AppSelect.vue'
import KbGrepResultView from '../components/KbGrepResult.vue'
import FileEntryList from '../components/FileEntryList.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { parentDir } from '../utils/file-util'
import { useScrollPage } from '../utils/scroll-page'
import { showToast } from '../components/toast'

/** 知识库面板：search 搜索 / files 文件列表 / convert 文档转换 / skipped 跳过文件 */
type KbPanel = 'search' | 'files' | 'convert' | 'skipped'

/** 搜索方式：smart 智能检索（索引 + 模型）/ grep 内容匹配（直读原文）/ name 文件名匹配 */
type KbSearchKind = 'smart' | 'grep' | 'name'

/** 当前面板 */
const view = ref<KbPanel>('search')

/** 功能说明弹窗开关 */
const helpOpen = ref(false)
/** 是否展开检索来源和排序分数，日常搜索默认隐藏。
 * @author xiangwei
 */
const showSearchDiagnostics = ref(false)
/** 清理失效索引确认弹窗开关 */
const cleanOrphansOpen = ref(false)
/** 清空全部索引确认弹窗开关 */
const clearOpen = ref(false)
/** 重建索引确认弹窗开关 */
const rebuildOpen = ref(false)
/** 重建索引进行中标记 */
const rebuilding = ref(false)
/** 功能说明条目 */
/** 运行机制步骤（功能说明弹窗顶部：数据进入 → 检索流水线 → AI 使用） */
const mechSteps: MechanismStep[] = [
    {
        title: '数据进入',
        icon: IconVectorPolygon,
        sub: '把文档放进文件管理目录即可：开启自动维护（或手动向量化）后，docx / xlsx 先转为同目录 Markdown，文本按段落切块，由本地嵌入模型转成向量写入索引——文件显示「已索引」即进入可检索状态。表格数据（csv / tsv / Excel 产物 / 大表格）与超大文件只索引文件名与表结构 / 章节标题（显示「仅元信息」），正文不入库，既省内存又不污染检索；嵌入按小批分批进行，同时只跑一轮，不会把内存吃满。'
    },
    {
        title: '检索流水线',
        icon: IconBookSearch,
        sub: '输入问题后后台走五步：查询改写（本地模型优化措辞）→ 向量路 + 关键词路双路召回 → RRF 融合去重 → 智能检索（重排模型精排候选）→ 语义分带排序。改写与重排同受「智能检索」开关控制——关闭时不加载两个模型（省约 374MB 内存），检索降级为无改写 + RRF 融合排序，依旧可用。想按关键字精确找原文时，把搜索方式换成「内容匹配」：直读文件原文匹配，不走向量库、不加载模型。'
    },
    {
        title: 'AI 使用',
        icon: IconBrain,
        sub: 'AI 工具接入后，可按指令调用 kb_search 查找资料，命中片段附原文位置。是否主动检索取决于工具的指令和实际调用，存疑时请打开原文核对。查找精确字段、行号或表格正文时，可调用 kb_grep 直读原文。表格与超大文件的语义搜索只覆盖名称和结构，明细需查看原文件。'
    }
]

/** 自动维护频率文案（与主进程合并窗口共用同一常量，避免文案与实际节奏脱节） */
const maintainIntervalText = `约 ${KB_MAINTAIN_INTERVAL_MIN} 分钟一轮`

const helps = [
    {
        title: '自动维护',
        icon: IconVectorPolygon,
        sub: `在设置中开启「自动维护知识库」后，工作空间目录中的文档变更会合并为${maintainIntervalText}，自动完成转换与向量化，进度显示在程序右下角，无需手动处理。`
    },
    {
        title: '刷新',
        icon: IconRefresh,
        sub: '重新扫描文件管理根目录下的文本文件，并刷新各文件的索引状态。'
    },
    {
        title: '准备搜索（手动）',
        icon: IconVectorPolygon,
        sub: '勾选文件后点“准备搜索所选”，也可对单个文件点“准备搜索”。后台会将文本建立搜索索引。开启自动维护后仍可手动提交；正在处理其他文件时会自动排队。'
    },
    {
        title: '智能检索',
        icon: IconBookSearch,
        sub: '搜索方式选「智能检索」：输入自然语言，按语义（余弦相似度）返回最相关的文件片段，适合记不清关键词的模糊查找。表格数据与超大文件只索引了元信息，检索时按文件名、字段名或章节标题命中，打开原文件看明细。'
    },
    {
        title: '内容匹配',
        icon: IconFileText,
        sub: '搜索方式选「内容匹配」：直接扫描文件原文按关键字匹配（类 IDE 的全局搜索），返回文件 + 行号 + 行内容并高亮命中。不走向量索引、不加载任何模型，因此未索引、仅元信息、已跳过的文件同样能搜到，结果永远与磁盘内容一致；支持区分大小写 / 正则 / 全词，单文件超过 4MB 会跳过。'
    },
    {
        title: '文件名匹配',
        icon: IconFileText,
        sub: '搜索方式选“文件名匹配”：只匹配文件与目录的名称、路径片段，不读文件内容。点击结果即可在工作空间打开；也可使用标题栏的「搜索全部」。'
    },
    {
        title: '相似文件',
        icon: IconDatabaseSearch,
        sub: '以某个文件为样本，找出语义最接近的其他文件（结果以弹窗展示），用于发现同类或相关资料。'
    },
    {
        title: '文档转换',
        icon: IconFileExport,
        sub: '把 .doc / .docx / .xls / .xlsx 转为同目录同名 Markdown，作为向量化素材；开启自动维护后后台会自动处理，也可随时勾选文档手动转换。单个工作表超过 2 万行只转前 2 万行（这类表格在知识库里本来只索引表结构）。转换失败的文档会显示失败原因且不再自动重试，修好问题后点卡片上的「重试」或勾选后重新转换即可。'
    },
    {
        title: '跳过文件',
        icon: IconBan,
        sub: '向量化时报错的文件会被标记「已跳过」，自动维护不再重复处理，原因显示在列表里；这些文件不在「文件列表」中展示，统一在这里管理。问题修好后点「重新尝试」会解除标记并重试向量化（自动维护开启时等下一轮处理），仍失败会重新标记；文件被修改后标记自动失效。'
    },
    {
        title: '仅名称与结构',
        icon: IconDatabaseSearch,
        sub: '表格数据（csv / tsv、Excel 转换产物、表格行占比高的 Markdown）与超大文件只索引文件名、路径和表结构 / 章节标题，正文不进向量库——这类内容逐行切块既占内存又几乎没有检索价值。按文件名或字段名仍能检索到对应文件。'
    },
    {
        title: '重建索引',
        icon: IconRefresh,
        sub: '清空全部向量索引后按当前规则重新向量化，用于修掉历史索引（旧规则下表格 / 超大文件被全文索引）。文件较多时耗时较长，进度显示在右下角。'
    },
    {
        title: '状态徽章',
        icon: IconInfo,
        sub: '待准备搜索：尚未建立智能检索索引；可搜索：已准备好；仅名称与结构：正文未参与智能检索，可按文件名、字段名或章节标题找到后打开原文；待更新：文件修改后等待重新处理。已跳过的文件在“跳过文件”页查看原因。'
    },
    {
        title: '统计标签',
        icon: IconDatabaseSearch,
        sub: '文件：扫描到的文本文件总数；已索引：可直接检索；过期：文件被改需重建；未索引：待处理；已跳过：无法向量化、不再重复处理（不在文件列表展示，点该标签直接跳转）；仅元信息：只建了元信息与摘要的文件；向量块：库内向量总条数；索引占用：向量 + 文本写入数据库的实际体积（悬浮看分项）；原文体积：知识库目录下文本文件总大小（含未索引文件，与索引占用是两个口径）。'
    }
]
/** 统计概览 */
const stats = ref<KbStats | null>(null)

/** 索引占用悬浮说明（分项 + 统计口径，避免与原文体积混淆） */
const indexSizeTitle = computed(() => {
    if (!stats.value) return ''
    const parts = [
        `索引占用合计 ${formatSize(stats.value.index_bytes)}`,
        `向量 ${formatSize(stats.value.vector_bytes)} · 文本 ${formatSize(stats.value.text_bytes)}`,
        '口径：知识库写入数据库的有效数据量（向量 BLOB + 分块文本 + 父段文本），不含 SQLite 索引 B 树与 FTS 影子表的额外开销'
    ]
    return parts.join('\n')
})

/** 模型详情弹窗开关 */
const modelsOpen = ref(false)

/**
 * 三模型静态描述（角色 / 名称 / 体积 / 用途说明）
 * ready 与 path 运行时从 stats 取，见 modelDetails
 */
const MODEL_DESCS = [
    {
        role: '嵌入模型',
        name: 'bge-small-zh-v1.5',
        size: '23.3MB',
        desc: '文本向量化：文档切块后转为 512 维向量，是语义检索（向量路召回）与相似文件推荐的基础；查询与文档在同一向量空间计算余弦相似度。'
    },
    {
        role: '查询改写',
        name: 'flan-t5-small（q8）',
        size: '95MB',
        desc: '门控改写：对长句 / 口语化查询生成书面化改写，跑在 utilityProcess 子进程、不阻塞主进程；改写经相关性校验（与原查询余弦 ≥0.55）才生效，跑题一律弃用；模型缺失时自动降级为规则词典兜底。受「智能检索」开关控制，关闭时不加载（省内存），查询原样走召回。'
    },
    {
        role: '智能检索（模型重排）',
        name: 'bge-reranker-base（q8）',
        size: '279MB',
        desc: '智能检索：用交叉编码器对 RRF 候选逐对打分（query, chunk）→ sigmoid → 归一化，作为三因子重排的相关度项；受「智能检索」开关控制，关闭时不加载（省内存）；开关关闭 / 模型缺失 / 超时则跳过模型打分，相关度回退 RRF 融合分。'
    }
]

/** 模型详情（静态描述 + 运行时就绪状态与目录） */
const modelDetails = computed(() => {
    if (!stats.value) return []
    return [
        {
            ...MODEL_DESCS[0],
            ready: stats.value.ready,
            enabled: true,
            path: stats.value.model_path
        },
        {
            ...MODEL_DESCS[1],
            ready: stats.value.rewrite_model.ready,
            enabled: stats.value.rewrite_model.enabled,
            path: stats.value.rewrite_model.model_path
        },
        {
            ...MODEL_DESCS[2],
            ready: stats.value.rerank_model.ready,
            enabled: stats.value.rerank_model.enabled,
            path: stats.value.rerank_model.model_path
        }
    ]
})

/** 已启用模型数（智能检索关闭时改写 / 重排不计入，只显示嵌入模型） */
const modelsReadyCount = computed(() => modelDetails.value.filter((m) => m.enabled).length)

/** 模型状态汇总文案（如 3/3 就绪） */
const modelsReadyText = computed(
    () => `${modelsReadyCount.value}/${modelDetails.value.length} 就绪`
)
/** 语义检索关键词 */
const query = ref('')
/** 搜索方式：smart 智能检索（索引 + 模型）/ grep 内容匹配（直读原文）/ name 文件名匹配 */
const searchKind = ref<KbSearchKind>('smart')
/** 搜索方式说明（悬浮提示） */
const searchKindHints: Record<KbSearchKind, string> = {
    smart: '走索引检索：向量 / 关键词 / 混合召回 + 模型重排，能按语义找相关内容（需要先向量化）。',
    grep: '类 IDE 全局搜索：直接扫描文件原文匹配关键字，带行号与行内容；不依赖索引，未索引 / 仅元信息 / 已跳过文件同样能搜到。',
    name: '只匹配文件名与相对路径，不读文件内容：最快，适合记得文件名、路径片段（如目录名）的场景。'
}
/** 搜索方式下拉选项 */
const searchKindOptions: AppSelectOption[] = [
    { label: '智能检索', value: 'smart', hint: searchKindHints.smart },
    { label: '内容匹配', value: 'grep', hint: searchKindHints.grep },
    { label: '文件名匹配', value: 'name', hint: searchKindHints.name }
]
/** 内容匹配：区分大小写 */
const grepCaseSensitive = ref(false)
/** 内容匹配：按正则匹配 */
const grepUseRegex = ref(false)
/** 内容匹配：全词匹配 */
const grepWholeWord = ref(false)
/** 内容匹配进行中标记 */
const grepping = ref(false)
/** 内容匹配原始结果（命中统计与扫描量展示用） */
const grepResult = ref<KbGrepResult | null>(null)
/** 内容匹配请求序号（竞态消歧：仅最后一次发起的匹配生效） */
let grepSeq = 0
/** 文件名匹配结果（file.search，与全局搜索弹窗同一接口，两处行为一致） */
const nameResults = ref<FileEntry[]>([])
/** 文件名匹配进行中标记 */
const nameSearching = ref(false)
/** 文件名匹配请求序号 */
let nameSeq = 0
/** 检索结果命中（片段） */
const resultHits = ref<KbSearchHit[]>([])
/** 检索模式：hybrid 混合 / semantic 语义 / keyword 关键词 */
const searchMode = ref<KbSearchMode>('hybrid')
/** 检索模式说明（悬浮提示） */
const searchModeHints: Record<KbSearchMode, string> = {
    hybrid: '改写 → 双路召回（向量阈值过滤）→ RRF 融合 → 模型重排（智能检索）→ 三因子粗排；既懂语义相近，也能精确命中原文。',
    semantic: '基于向量余弦相似度检索语义相近内容（低相似度候选直接过滤），需要本地嵌入模型。',
    keyword:
        '基于全文索引（FTS5）精确匹配关键词（分词补召回），不依赖嵌入模型，适合专有名词 / 代码检索。'
}
/** 检索模式下拉选项 */
const searchModeOptions: AppSelectOption[] = [
    { label: '混合检索', value: 'hybrid', hint: searchModeHints.hybrid },
    { label: '语义检索', value: 'semantic', hint: searchModeHints.semantic },
    { label: '关键词检索', value: 'keyword', hint: searchModeHints.keyword }
]
/** 显示方式：content 内容片段 / file 文件级 */
const displayMode = ref<KbDisplayMode>('content')
/** 显示方式说明（悬浮提示） */
const displayModeHints: Record<KbDisplayMode, string> = {
    content: '展示命中的文本片段，可直接预览上下文内容。',
    file: '按文件聚合，展示命中的文件列表。'
}
/** 显示方式下拉选项 */
const displayModeOptions: AppSelectOption[] = [
    { label: '内容', value: 'content', hint: displayModeHints.content },
    { label: '文件', value: 'file', hint: displayModeHints.file }
]
/** 输入防抖定时器（组件停用时清理） */
let searchTimer: ReturnType<typeof setTimeout> | null = null
/** 改写元信息（改写环节启用并触发时返回，展示「已改写」徽章） */
const rewriteMeta = ref<KbRewriteMeta | null>(null)
/** 重排元信息（重排环节启用时返回，未使用智能检索时提示） */
const rerankMeta = ref<KbRerankMeta | null>(null)
/** 缓存命中标记（命中时展示徽章） */
const cacheMeta = ref<KbCacheMeta | null>(null)
/** 检索链路 trace（可观测：降级原因 / 分带诊断） */
const traceMeta = ref<KbTrace | null>(null)
/** 降级原因列表（非空时结果区显示「降级」黄点徽章） */
const degradedList = computed(() => traceMeta.value?.degraded ?? [])

/** 清理搜索结果与上一次查询的诊断信息，并使在途请求失效 */
function clearSearchState(): void {
    searchSeq++
    grepSeq++
    nameSeq++
    resultHits.value = []
    fileHits.value = []
    grepResult.value = null
    nameResults.value = []
    rewriteMeta.value = null
    rerankMeta.value = null
    cacheMeta.value = null
    traceMeta.value = null
    searchError.value = false
}

// 切换搜索方式 / 检索模式 / 显示方式 / 匹配选项：清空旧结果并自动重新检索
watch([searchKind, searchMode, displayMode, grepCaseSensitive, grepUseRegex, grepWholeWord], () => {
    clearSearchState()
    if (query.value.trim()) {
        void doSearch()
    }
})
/** 文件级检索结果 */
const fileHits = ref<KbFileSearchHit[]>([])
/** 勾选的文件路径 */
const selected = ref<string[]>([])
/** 全部待向量化（未索引 / 过期）文件路径：概览接口返回，分页下「全选」仍覆盖全部待处理文件 */
const actionablePaths = ref<string[]>([])
/** 下次首屏加载是否强制重扫目录（刷新按钮用，其余情况走主进程短时扫描缓存） */
const forceRescan = ref(false)
/** 向量化进行中标记 */
const vectorizing = ref(false)
/** 清空索引进行中标记（防重复点击） */
const clearing = ref(false)
/** 检索进行中标记 */
const searching = ref(false)
/** 最近一次检索是否失败 */
const searchError = ref(false)
/** 正在分析相似性的文件路径 */
const comparing = ref('')
/** 勾选待转换的文档路径 */
const convertSelected = ref<string[]>([])
/** 全部待转换（未转换 / 需重新转换）文档路径：分页下「全选」仍覆盖全部待处理文档 */
const convertActionablePaths = ref<string[]>([])
/** 转换进行中标记 */
const converting = ref(false)
/** 相似文件结果面板（非空时在文件列表顶部展示） */
const similarPanel = ref<{ targetName: string; results: KbSimilarResult[] } | null>(null)
/** 是否开启知识库自动维护 */
const autoMaintain = ref(false)
/** 被标记为「跳过」的文件（无法向量化，自动维护不再重复处理） */
const skippedFiles = ref<KbSkippedFile[]>([])
/** 跳过文件列表加载中标记 */
const skippedLoading = ref(false)
/** 跳过文件列表首次加载完成标记 */
const skippedLoaded = ref(false)
/** 取消跳过标记处理中标记 */
const unskipping = ref(false)
/** 自动维护进度事件取消订阅函数 */
let unsubProgress: (() => void) | null = null

/** 状态中文标签 */
const STATUS_LABELS: Record<KbFileStatus, string> = {
    not_indexed: '待准备搜索',
    indexed: '可搜索',
    stale: '待更新',
    skipped: '已跳过'
}

/** 列表卡片交错入场延迟：只有首屏前若干张错开，翻页追加的卡片不再延迟（长列表更跟手） */
const STAGGER_LIMIT = 10
/** 单张卡片入场延迟步长（毫秒） */
const STAGGER_STEP_MS = 30

/**
 * 计算列表卡片入场动画延迟
 *
 * @param index 卡片序号
 * @returns CSS 变量值
 */
function itemDelay(index: number): string {
    return `${Math.min(index, STAGGER_LIMIT) * STAGGER_STEP_MS}ms`
}

/**
 * 文件列表取数（概览接口一次扫描同时产出统计，避免列表与统计各遍历一遍目录）
 *
 * @param offset 起始偏移
 * @param limit 本页条数
 * @param opts.reset 是否为本轮首屏加载（首屏按需强制重扫）
 * @returns 本页数据与总数（失败返回 undefined）
 */
async function fetchFilePage(
    offset: number,
    limit: number,
    opts: { reset: boolean }
): Promise<{ items: KbFile[]; total: number } | undefined> {
    const refresh = opts.reset && forceRescan.value
    if (opts.reset) forceRescan.value = false
    const data = await callApi(
        () => desktopApi.kb.overview({ offset, limit, refresh }),
        '扫描文件失败'
    )
    if (!data) return undefined
    stats.value = data.stats
    actionablePaths.value = data.actionable_paths
    if (opts.reset) {
        // 清理已消失文件残留的勾选（概览接口带回全部待处理路径，跨页也准确）
        const allowed = new Set(data.actionable_paths)
        selected.value = selected.value.filter((path) => allowed.has(path))
    }
    return { items: data.items, total: data.total }
}

/** 文件列表滚动分页（每页 KB_LIST_PAGE_SIZE 条，触底自动追加） */
const filesPage = useScrollPage<KbFile>({
    pageSize: KB_LIST_PAGE_SIZE,
    fetch: fetchFilePage,
    keyOf: (file) => file.path
})
const {
    items: files,
    total: fileTotal,
    hasMore: fileHasMore,
    loading: fileLoading,
    loadingMore: fileLoadingMore,
    loaded: fileLoaded,
    sentinel: filesSentinel,
    loadMore: loadMoreFiles
} = filesPage

/**
 * 绑定文件列表底部哨兵元素（进入视口即自动加载下一页）
 *
 * @param el 哨兵 DOM（卸载时为 null）
 */
function bindFilesSentinel(el: Element | ComponentPublicInstance | null): void {
    filesSentinel.value = el instanceof HTMLElement ? el : null
}

/**
 * 文档转换列表取数（分页）
 *
 * @param offset 起始偏移
 * @param limit 本页条数
 * @param opts.reset 是否为本轮首屏加载
 * @returns 本页数据与总数（失败返回 undefined）
 */
async function fetchConvertPage(
    offset: number,
    limit: number,
    opts: { reset: boolean }
): Promise<{ items: KbConvertFile[]; total: number } | undefined> {
    const data = await callApi(() => desktopApi.kb.convertScan({ offset, limit }), '扫描文档失败')
    if (!data) return undefined
    convertActionablePaths.value = data.actionable_paths
    if (opts.reset) {
        const allowed = new Set(data.actionable_paths)
        convertSelected.value = convertSelected.value.filter((path) => allowed.has(path))
    }
    return { items: data.items, total: data.total }
}

/** 文档转换列表滚动分页 */
const convertPage = useScrollPage<KbConvertFile>({
    pageSize: KB_LIST_PAGE_SIZE,
    fetch: fetchConvertPage,
    keyOf: (conv) => conv.path
})
const {
    items: convertFiles,
    total: convertTotal,
    hasMore: convertHasMore,
    loading: convertLoading,
    loadingMore: convertLoadingMore,
    loaded: convertLoaded,
    sentinel: convertSentinel,
    loadMore: loadMoreConverts
} = convertPage

/**
 * 绑定文档转换列表底部哨兵元素（进入视口即自动加载下一页）
 *
 * @param el 哨兵 DOM（卸载时为 null）
 */
function bindConvertSentinel(el: Element | ComponentPublicInstance | null): void {
    convertSentinel.value = el instanceof HTMLElement ? el : null
}

/**
 * 加载文件列表首屏（含统计与自动维护开关）
 *
 * @param force 是否强制重新扫描目录（绕过主进程短时扫描缓存）
 */
async function loadFiles(force = false): Promise<void> {
    forceRescan.value = force
    // 列表与设置并行取：设置读取不阻塞首屏渲染
    const [, settingsData] = await Promise.all([
        filesPage.reload(),
        callApi(() => desktopApi.settings.get(), '读取设置失败')
    ])
    if (settingsData) autoMaintain.value = settingsData.kbAutoMaintain
}

/**
 * 按当前面板加载尚未加载过的列表数据（转换 / 跳过文件按需懒加载）
 *
 * @param panel 目标面板
 */
function ensurePanelData(panel: KbPanel): void {
    if (panel === 'convert' && !convertLoaded.value) {
        void convertPage.reload()
    }
    if (panel === 'skipped' && !skippedLoaded.value) {
        void loadSkipped()
    }
}

// 切换面板时才加载对应列表：进入页面不再一次性扫描文本文件 + 文档 + 统计
watch(view, (panel) => ensurePanelData(panel))

/**
 * 刷新（清空检索结果与勾选），完成后提示用户已刷新
 */
async function refresh(): Promise<void> {
    resultHits.value = []
    selected.value = []
    await loadFiles(true)
    if (convertLoaded.value) {
        await convertPage.reload()
    }
    if (skippedLoaded.value) {
        await loadSkipped()
    }
    showToast('已刷新文件列表与索引状态', 'success')
}

/** 是否已全选全部待向量化文件 */
const allSelected = computed(
    () => actionablePaths.value.length > 0 && selected.value.length === actionablePaths.value.length
)

/** 是否已全选全部待转换文档 */
const convertAllSelected = computed(
    () =>
        convertActionablePaths.value.length > 0 &&
        convertSelected.value.length === convertActionablePaths.value.length
)

/**
 * 切换全选：仅全选待向量化文件（未索引 / 过期），已索引 / 已跳过文件自动排除
 */
function toggleSelectAll(): void {
    selected.value = allSelected.value ? [] : [...actionablePaths.value]
}

/**
 * 切换勾选单个待向量化文件
 *
 * @param file 文件
 */
function toggleSelect(file: KbFile): void {
    // 已索引 / 已跳过文件不参与手动向量化，忽略勾选（全选时也已排除）
    if (file.status === 'indexed' || file.status === 'skipped') return
    selected.value = selected.value.includes(file.path)
        ? selected.value.filter((path) => path !== file.path)
        : [...selected.value, file.path]
}

/**
 * 向量化勾选的文件
 */
async function vectorizeSelected(): Promise<void> {
    if (selected.value.length === 0 || vectorizing.value || rebuilding.value || clearing.value) {
        return
    }
    const paths = selected.value.slice()
    // 点击后立即清空勾选：处理期间选中状态已无意义，界面即时取消所有选中
    selected.value = []
    vectorizing.value = true
    notifyVectorizeQueue()
    const result = await callApi(() => desktopApi.kb.vectorize(paths), '向量化失败')
    vectorizing.value = false
    if (result) {
        showToast(`向量化完成：成功 ${result.ok} / 共 ${result.total}`, 'success')
    }
    await loadFiles()
}

/**
 * 向量化单个文件
 *
 * @param file 文件
 */
async function vectorizeOne(file: KbFile): Promise<void> {
    if (vectorizing.value || rebuilding.value || clearing.value) return
    vectorizing.value = true
    notifyVectorizeQueue()
    const result = await callApi(() => desktopApi.kb.vectorize([file.path]), '向量化失败')
    vectorizing.value = false
    if (result && result.items[0]?.ok) {
        showToast(`「${file.name}」已向量化（${result.items[0].chunks} 块）`, 'success')
    } else if (result?.items[0]?.error) {
        showToast(result.items[0].error, 'error')
    }
    await loadFiles()
    if (skippedLoaded.value) {
        await loadSkipped()
    }
}

/**
 * 自动维护开启时提示手动任务可能需要排队。
 *
 * @author xiangwei
 */
function notifyVectorizeQueue(): void {
    if (autoMaintain.value) {
        showToast('已提交向量化，其他向量化进行中时会排队', 'info')
    }
}

/**
 * 取消单个文件的向量索引（删除其全部向量与索引记录）
 *
 * @param file 文件
 */
async function clearOne(file: KbFile): Promise<void> {
    const cleared = await callApi(() => desktopApi.kb.clear([file.path]), '取消索引失败')
    if (cleared && cleared > 0) {
        showToast(`「${file.name}」已取消索引（需重新向量化才能检索）`, 'success')
        await loadFiles()
    }
}

/**
 * 清理原文件已不存在的索引，并刷新知识库视图。
 */
async function confirmCleanOrphans(): Promise<void> {
    cleanOrphansOpen.value = false
    clearing.value = true
    try {
        const cleared = await callApi(() => desktopApi.kb.cleanOrphans(), '清理失效索引失败')
        if (cleared === undefined) return

        showToast(
            cleared > 0 ? `已清理 ${cleared} 个失效文件索引` : '没有需要清理的失效索引',
            'success'
        )
        if (searchKind.value === 'smart') {
            clearSearchState()
            if (view.value === 'search' && query.value.trim()) void doSearch()
        }
        await loadFiles(true)
        if (skippedLoaded.value) await loadSkipped()
    } finally {
        clearing.value = false
    }
}

/**
 * 确认清空全部向量索引
 */
async function confirmClearAll(): Promise<void> {
    // 点击确认立即关闭弹窗，清空过程由右下角浮动进度条展示
    clearOpen.value = false
    clearing.value = true
    try {
        const cleared = await callApi(() => desktopApi.kb.clear(), '清空索引失败')
        if (cleared !== undefined) {
            showToast(`已清空 ${cleared} 个文件的向量索引`, 'success')
            await loadFiles()
            if (skippedLoaded.value) {
                await loadSkipped()
            }
        }
    } finally {
        clearing.value = false
    }
}

/**
 * 确认重建索引：清空全部索引后按当前规则重新向量化
 *
 * 表格数据与超大文件会被降级为「仅元信息」，用于修掉旧规则下的全量索引。
 */
async function confirmRebuild(): Promise<void> {
    // 点击确认立即关闭弹窗，过程由右下角浮动进度条展示
    rebuildOpen.value = false
    rebuilding.value = true
    try {
        const result = await callApi(() => desktopApi.kb.rebuild(), '重建索引失败')
        if (result) {
            showToast(
                `重建完成：清空 ${result.cleared} 个文件，成功 ${result.ok} / 共 ${result.total}`,
                'success'
            )
        }
    } finally {
        rebuilding.value = false
    }
    await loadFiles(true)
    if (skippedLoaded.value) {
        await loadSkipped()
    }
}

/**
 * 混合检索命中来源的中文标记
 *
 * @param type 命中来源类型
 * @returns 中文标记文案
 */
function matchLabel(type: KbMatchType): string {
    if (type === 'semantic') return '语义'
    if (type === 'keyword') return '关键词'
    return '双路'
}

/**
 * 混合检索命中来源标记的悬浮说明（解释该标签出现的原因）
 *
 * @param type 命中来源类型
 * @returns 说明文案
 */
function matchHint(type: KbMatchType): string {
    if (type === 'semantic') {
        return '该命中由语义向量相似度召回：与查询语义相近，未必含原文关键词'
    }
    if (type === 'keyword') {
        return '该命中由关键词全文匹配召回：原文包含查询关键词（BM25 打分）'
    }
    return '该命中同时被语义与关键词两路召回，融合分更高，相关度更可靠'
}

/** 空态标题（搜索方式不同，动作不同） */
const emptyTitle = computed(() =>
    searchKind.value === 'smart' ? '输入问题，开始检索' : '输入关键字，开始匹配'
)

/** 搜索框占位文案（内容 / 文件名匹配都不走向量库，明确提示） */
const searchPlaceholder = computed(() => {
    if (searchKind.value === 'grep') {
        return '按关键字匹配文件内容（直读原文，不走向量索引）…'
    }
    if (searchKind.value === 'name') {
        return '按关键字匹配文件名与路径（不读内容，不走向量索引）…'
    }
    return '输入关键词或自然语言，自动检索…'
})

/** 空态说明文案（按搜索方式与检索模式区分） */
const emptySub = computed(() => {
    if (query.value.trim()) {
        return '可以换个更具体的词，或切换“内容匹配”“文件名匹配”。资料尚未准备好时，也可前往文件列表查看状态。'
    }
    if (searchKind.value === 'grep') {
        return '输入原文中的词语，查看对应文件、行号和上下文，无需等待智能检索准备完成。'
    }
    if (searchKind.value === 'name') {
        return '输入文件名或目录名的一部分，快速找到资料并在工作空间打开。'
    }
    if (searchMode.value === 'semantic') {
        return '用一句话描述你想找的内容，不必记住原文中的准确词语。'
    }
    if (searchMode.value === 'keyword') {
        return '输入原文中的关键词，查找已准备好的资料。'
    }
    return '输入问题或关键词，例如“合同审批规则”。点击结果可打开原文核对。'
})

/** 打分标签悬浮说明（展示分 = 排序主键 + 三因子分解，D8 修复） */
function scoreBadgeTitle(hit: KbSearchHit | KbFileSearchHit): string {
    let base = ''
    if (rerankMeta.value) {
        base = rerankMeta.value.enabled
            ? '语义展开分（智能检索：bge-reranker 打分，logit 展开，排序主键）'
            : '三因子加权总分（相关度+时间+点击，未使用智能检索）'
    } else if (searchMode.value === 'semantic') {
        base = '相关度（语义向量余弦相似度）'
    } else if (searchMode.value === 'keyword') {
        base = '相关度（关键词 BM25 匹配强度，按结果集归一化）'
    } else {
        base = '相关度（语义 + 关键词融合，按结果集归一化）'
    }
    const parts = [`${base}：${(hit.score * 100).toFixed(0)}（用于排序，不代表正确概率）`]
    if (hit.rerank_score !== undefined && Math.abs(hit.rerank_score - hit.score) > 0.001) {
        parts.push(`语义 ${(hit.rerank_score * 100).toFixed(1)}%`)
    }
    if (hit.time_score !== undefined) {
        parts.push(`时间 ${(hit.time_score * 100).toFixed(0)}%`)
    }
    if (hit.click_score !== undefined) {
        parts.push(`点击 ${(hit.click_score * 100).toFixed(0)}%`)
    }
    return parts.join(' · ')
}

/** 改写徽章悬浮说明（展示改写来源与校验信息） */
const rewriteBadgeTitle = computed(() => {
    if (!rewriteMeta.value) return ''
    const source =
        rewriteMeta.value.source === 'model' ? '本地改写模型（flan-t5-small）' : '规则词典'
    let text = `查询已改写（来源：${source}，耗时 ${rewriteMeta.value.took_ms}ms）`
    if (rewriteMeta.value.validated) {
        text += `；已通过相关性校验（弃用 ${rewriteMeta.value.dropped} 条跑题改写）`
    }
    return text
})

/** 重排徽章悬浮说明（展示智能检索打分参数与耗时） */
const rerankBadgeTitle = computed(() => {
    if (!rerankMeta.value) return ''
    if (!rerankMeta.value.enabled) {
        return '未使用智能检索：开关关闭或模型缺失 / 超时，相关度回退 RRF 融合分'
    }
    return `智能检索：bge-reranker-base 交叉编码器打分（${rerankMeta.value.candidates} 候选，${
        rerankMeta.value.took_ms
    }ms）`
})

/**
 * 输入防抖自动检索（停止输入 1000ms 后触发，输入持续变化期间不发起查询）
 */
function scheduleSearch(): void {
    if (searchTimer) {
        clearTimeout(searchTimer)
    }
    searchTimer = setTimeout(() => {
        searchTimer = null
        void doSearch()
    }, 1000)
}

/** 检索请求序号（竞态消歧：仅最后一次发起的检索结果生效） */
let searchSeq = 0

/**
 * 知识库检索（按当前搜索方式分派）
 *
 * - smart：智能检索（向量 / 关键词 / 混合召回 + 模型重排），需要先向量化
 * - grep：内容匹配，直读文件原文按关键字匹配（不经过向量索引）
 * - name：文件名匹配，走 file.search（与全局搜索弹窗同一接口）
 *
 * 过期响应丢弃：输入仍在变化时旧请求返回不覆盖新查询结果。
 */
async function doSearch(): Promise<void> {
    if (searchKind.value === 'grep') {
        await doGrep()
        return
    }
    if (searchKind.value === 'name') {
        await doFileNameSearch()
        return
    }
    const kw = query.value.trim()
    if (!kw) {
        clearSearchState()
        return
    }
    const seq = ++searchSeq
    searching.value = true
    searchError.value = false
    const result = await callApi(
        () => desktopApi.kb.search(kw, 10, searchMode.value, displayMode.value),
        '检索失败'
    )
    // 无论结果是否被取代，本次请求的进行中标记都要立刻清掉
    searching.value = false
    // 已有更新的检索请求发出（用户又输入 / 切换了模式），丢弃本次结果
    if (seq !== searchSeq || searchKind.value !== 'smart') return
    if (result) {
        if (displayMode.value === 'file') {
            fileHits.value = result.hits as KbFileSearchHit[]
        } else {
            resultHits.value = result.hits as KbSearchHit[]
        }
        // 记录 RAG 元信息（改写 / 重排 / 缓存命中），供结果面板展示
        rewriteMeta.value = result.rewrite ?? null
        rerankMeta.value = result.rerank ?? null
        cacheMeta.value = result.cache ?? null
        traceMeta.value = result.trace ?? null
    } else {
        clearSearchState()
        searchError.value = true
    }
}

/**
 * 内容匹配（类 IDE Find in Files）：直读原文按关键字 / 正则匹配，不经过向量索引
 *
 * 正则非法时主进程抛错，callApi 统一提示；旧请求结果按序号丢弃。
 */
async function doGrep(): Promise<void> {
    const kw = query.value.trim()
    if (!kw) {
        clearSearchState()
        return
    }
    const seq = ++grepSeq
    grepping.value = true
    searchError.value = false
    const result = await callApi(
        () =>
            desktopApi.kb.grep({
                query: kw,
                useRegex: grepUseRegex.value,
                caseSensitive: grepCaseSensitive.value,
                wholeWord: grepWholeWord.value
            }),
        '内容匹配失败'
    )
    // 无论结果是否被取代，本次请求的进行中标记都要立刻清掉
    grepping.value = false
    // 已有更新的匹配请求发出，丢弃本次结果
    if (seq !== grepSeq || searchKind.value !== 'grep') return
    if (result) {
        grepResult.value = result
    } else {
        clearSearchState()
        searchError.value = true
    }
}

/**
 * 文件名匹配：只按名称匹配文件与目录（不读内容、不走向量库）
 *
 * 与全局搜索弹窗共用 file.search，两处行为一致。
 */
async function doFileNameSearch(): Promise<void> {
    const kw = query.value.trim()
    if (!kw) {
        clearSearchState()
        return
    }
    const seq = ++nameSeq
    nameSearching.value = true
    searchError.value = false
    const result = await callApi(() => desktopApi.file.search(kw), '文件名匹配失败')
    // 无论结果是否被取代，本次请求的进行中标记都要立刻清掉
    nameSearching.value = false
    // 已有更新的匹配请求发出，丢弃本次结果
    if (seq !== nameSeq || searchKind.value !== 'name') return
    if (result) {
        nameResults.value = result
    } else {
        clearSearchState()
        searchError.value = true
    }
}

/**
 * 切换内容匹配选项（开关即时生效并自动重搜）
 *
 * @param key 选项名
 */
function toggleGrepOption(key: 'caseSensitive' | 'useRegex' | 'wholeWord'): void {
    if (key === 'caseSensitive') grepCaseSensitive.value = !grepCaseSensitive.value
    if (key === 'useRegex') grepUseRegex.value = !grepUseRegex.value
    if (key === 'wholeWord') grepWholeWord.value = !grepWholeWord.value
}

/** 内容匹配扫描量文案（命中数 / 扫描量与耗时） */
const grepScanText = computed(() => {
    const result = grepResult.value
    if (!result) return ''
    const scope = `扫描 ${result.scanned_files} 文件 · ${formatSize(result.scanned_bytes)}`
    return `${scope} · ${result.took_ms}ms`
})

/**
 * 打开文件名匹配结果：目录在工作空间的目录树中定位；文本文件定位并打开；
 * 其他文件用系统默认应用打开并跳转所在目录（与全局搜索弹窗一致）
 *
 * @param entry 条目
 */
function openNameResult(entry: FileEntry): void {
    if (entry.is_dir) {
        void router.push(`/files?dir=${encodeURIComponent(entry.path)}`)
        return
    }
    if (entry.is_text && entry.size <= MAX_EDITABLE_FILE_SIZE) {
        void router.push(`/files?file=${encodeURIComponent(entry.path)}`)
        return
    }
    void callApi(() => desktopApi.file.open(entry.path), '系统打开失败')
    void router.push(`/files?dir=${encodeURIComponent(parentDir(entry.path))}`)
}

/**
 * 相似文件推荐
 *
 * @param file 文件
 */
async function findSimilar(file: KbFile): Promise<void> {
    if (file.status === 'not_indexed') return
    comparing.value = file.path
    const result = await callApi(() => desktopApi.kb.similar(file.path, 5), '分析相似文件失败')
    comparing.value = ''
    if (result) {
        // 相似结果在文件列表面板顶部单独展示，不占用搜索面板
        similarPanel.value = { targetName: file.name, results: result }
    }
}

/**
 * 刷新文档转换列表（转换页刷新按钮专用），完成后提示用户已刷新
 */
async function refreshConverts(): Promise<void> {
    await convertPage.reload()
    showToast('已刷新文档转换列表', 'success')
}

/**
 * 切换勾选单个可转换文档
 *
 * @param conv 可转换文档
 */
function toggleConvert(conv: KbConvertFile): void {
    if (converting.value) return
    // 已转换文档不参与手动转换，忽略勾选（全选时也已排除）；已过期需重新转换的可勾选
    if (conv.status === 'converted') return
    convertSelected.value = convertSelected.value.includes(conv.path)
        ? convertSelected.value.filter((path) => path !== conv.path)
        : [...convertSelected.value, conv.path]
}

/**
 * 转换状态中文标签
 *
 * @param status 转换状态
 * @returns 中文标签
 */
function convertStatusLabel(status: KbConvertStatus): string {
    if (status === 'converted') return '已转换'
    if (status === 'stale') return '需重新转换'
    if (status === 'failed') return '转换失败'
    return '未转换'
}

/**
 * 转换状态徽章样式
 *
 * @param status 转换状态
 * @returns 徽章类名
 */
function convertBadgeClass(status: KbConvertStatus): string {
    if (status === 'converted') return 'kb-indexed'
    if (status === 'stale') return 'kb-stale'
    if (status === 'failed') return 'kb-failed'
    return 'kb-not_indexed'
}

/**
 * 转换状态徽章悬浮说明（已过期解释为何要重转；失败展示原因）
 *
 * @param conv 可转换文档
 * @returns 说明文案
 */
function convertBadgeTitle(conv: KbConvertFile): string {
    if (conv.status === 'stale') return staleConvertTitle(conv)
    if (conv.status === 'failed') return `转换失败：${conv.error || '原因未记录'}`
    return ''
}

/**
 * 已过期转换条目的悬浮说明（解释为何需要重新转换）
 *
 * @param conv 可转换文档
 * @returns 说明文案
 */
function staleConvertTitle(conv: KbConvertFile): string {
    if (conv.source_mtime && conv.source_mtime !== conv.mtime) {
        return '源文档已被修改，产物 Markdown 已过期，请重新转换'
    }
    return '转换产物 Markdown 已丢失，请重新转换'
}

/**
 * 切换全选可转换文档
 */
function toggleConvertAll(): void {
    if (converting.value) return
    convertSelected.value = convertAllSelected.value ? [] : [...convertActionablePaths.value]
}

/**
 * 批量勾选转换选定文档为 Markdown（同目录同名 .md，写入关联记录）
 */
async function runConvert(): Promise<void> {
    if (converting.value || convertSelected.value.length === 0) return
    const paths = convertSelected.value.slice()
    // 点击后立即清空勾选：处理期间选中状态已无意义，界面即时取消所有选中
    convertSelected.value = []
    converting.value = true
    const result = await callApi(() => desktopApi.kb.convert(paths), '文档转换失败')
    converting.value = false
    if (result) {
        if (result.total > 0) {
            if (result.ok > 0) {
                const failedCount = result.total - result.ok
                showToast(
                    failedCount > 0
                        ? `转换完成：成功 ${result.ok} / 共 ${result.total}，失败 ${failedCount}（原因见列表）`
                        : `转换完成：成功 ${result.ok} / 共 ${result.total}`,
                    failedCount > 0 ? 'info' : 'success'
                )
            } else {
                // 全部失败：带出首个原因，别只给一句「转换失败」
                const firstError = result.items.find((item) => !item.ok)?.error
                showToast(firstError ? `转换失败：${firstError}` : '转换失败', 'error')
            }
        }
        // 刷新可转换列表 + 文件列表（产物 .md 已出现，可勾选向量化）
        await Promise.all([convertPage.reload(), loadFiles()])
    }
}

/**
 * 重试单个转换失败的文档（表单里逐条重试，自动维护模式下也可用）
 *
 * @param conv 可转换文档
 */
async function retryConvert(conv: KbConvertFile): Promise<void> {
    if (converting.value) return
    converting.value = true
    const result = await callApi(() => desktopApi.kb.convert([conv.path]), '文档转换失败')
    converting.value = false
    if (!result) return
    if (result.ok > 0) {
        showToast(`「${conv.name}」转换完成`, 'success')
    } else {
        const firstError = result.items[0]?.error
        showToast(
            firstError ? `「${conv.name}」转换失败：${firstError}` : `「${conv.name}」转换失败`,
            'error'
        )
    }
    await Promise.all([convertPage.reload(), loadFiles()])
}

/**
 * 扫描被标记为「跳过」的文件（无法向量化，自动维护不再处理）
 */
async function loadSkipped(): Promise<void> {
    skippedLoading.value = true
    const data = await callApi(() => desktopApi.kb.skipped(), '读取跳过文件失败')
    skippedLoading.value = false
    skippedLoaded.value = true
    if (data) skippedFiles.value = data
}

/**
 * 刷新跳过文件列表（刷新按钮专用），完成后提示用户已刷新
 */
async function refreshSkipped(): Promise<void> {
    await loadSkipped()
    showToast('已刷新跳过文件列表', 'success')
}

/**
 * 重新尝试被跳过的文件：清除跳过标记后提交向量化
 *
 * @param paths 目标文件路径（空 = 列表里全部）
 */
async function retrySkipped(paths?: string[]): Promise<void> {
    const targets = paths ?? skippedFiles.value.map((item) => item.path)
    if (targets.length === 0 || vectorizing.value || rebuilding.value || clearing.value) return
    unskipping.value = true
    vectorizing.value = true
    try {
        const cleared = await callApi(() => desktopApi.kb.unskip(targets), '取消跳过标记失败')
        if (cleared === undefined) return
        notifyVectorizeQueue()
        const result = await callApi(() => desktopApi.kb.vectorize(targets), '向量化失败')
        if (result) {
            showToast(
                `重新尝试 ${cleared} 个文件：成功 ${result.ok}`,
                result.ok > 0 ? 'success' : 'info'
            )
        }
        await Promise.all([loadSkipped(), loadFiles()])
    } finally {
        vectorizing.value = false
        unskipping.value = false
    }
}

/** 路由实例（跳转文件页签打开命中文件） */
const router = useRouter()

/**
 * 跳到文件页签并打开指定文件（检索命中 / 相似文件通用）
 *
 * @param path 文件绝对路径
 */
function openPath(path: string): void {
    // 点击埋点：结果卡打开文件即计数 +1（fire-and-forget，三因子重排的点击因子数据源）
    void desktopApi.kb.click(path)
    void router.push(`/files?file=${encodeURIComponent(path)}`)
}

/**
 * 标记结果「无帮助」（skip 负反馈）
 *
 * fire-and-forget：负反馈写入 kb_feedback（−0.5，半衰衰减），
 * 降低同类内容的点击因子排序权重（D15 反馈闭环）。
 *
 * @param path 文件绝对路径
 */
function markUnhelpful(path: string): void {
    void desktopApi.kb.feedback({ file_path: path, event_type: 'skip' })
    showToast('已标记无帮助，将降低此类内容的排序', 'info')
}

/**
 * 状态中文标签
 *
 * @param status 状态
 * @returns 中文标签
 */
function statusLabel(status: KbFileStatus): string {
    return STATUS_LABELS[status]
}

/**
 * 文件大小格式化
 *
 * @param bytes 字节数
 * @returns 可读大小（自动升到 GB）
 */
function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/**
 * 自动维护一轮结束后的刷新：文件列表与已加载过的面板一并重取
 */
async function refreshAfterMaintain(): Promise<void> {
    await loadFiles(true)
    if (convertLoaded.value) {
        await convertPage.reload()
    }
    if (skippedLoaded.value) {
        await loadSkipped()
    }
}

// 每次切回页签刷新（保持勾选与浏览位置，数据保持最新），
// 并在页签可见期间订阅自动维护进度：一轮维护结束后刷新列表与统计
onActivated(() => {
    unsubProgress?.()
    unsubProgress = desktopApi.kb.onProgress((event) => {
        if (!event.running) {
            void refreshAfterMaintain()
        }
    })
    void loadFiles(true)
    ensurePanelData(view.value)
})

// 切走时取消订阅并清理防抖定时器（被缓存的组件不走 onUnmounted，用 onDeactivated 配对清理）
onDeactivated(() => {
    unsubProgress?.()
    unsubProgress = null
    if (searchTimer) {
        clearTimeout(searchTimer)
        searchTimer = null
    }
})
</script>

<style scoped>
.usage-note {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 12px;
    padding: 12px 16px;
    border-left: 2px solid var(--accent);
    background: var(--soft);
}

.usage-note p,
.usage-copy p {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.usage-note .usage-example {
    margin-top: 3px;
    font-size: 12px;
    color: var(--ink-faint);
}

.usage-copy {
    display: grid;
    gap: 8px;
    margin-bottom: 16px;
}

.diagnostics-panel {
    margin-bottom: 12px;
    font-size: 12px;
    color: var(--ink-soft);
}

.diagnostics-panel > summary {
    cursor: pointer;
    padding: 8px 0;
}

.diagnostics-panel > summary span {
    margin-left: 10px;
    color: var(--ink-faint);
}

.diagnostics-panel > .stats-bar {
    margin-top: 4px;
}

.diagnostics-panel > summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
}

.search-options,
.diagnostics-toggle {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
}

.search-options .filter-item {
    display: flex;
    align-items: center;
    width: auto;
    gap: 8px;
}

.search-options .filter-item > span {
    white-space: nowrap;
}

.search-options .filter-item :deep(.app-select) {
    width: 110px;
}

.diagnostics-toggle input {
    accent-color: var(--accent);
}

.danger-text {
    color: var(--danger);
}

/* ---------- 自动维护状态徽标（页头操作区，药丸、无描边） ---------- */
.auto-banner {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 11px;
    border-radius: 999px;
    background: var(--accent-pale);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    cursor: default;
}

.auto-banner-icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}

.auto-banner-text {
    font-size: 12px;
    color: var(--ink);
}

/* 等宽数据文本（模型名 / 版本号 / 数值等），数字等宽对齐 */
.mono {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
}

/* ---------- 统计条 ---------- */
.stat-num.is-ok {
    color: var(--status-success);
}

.stat-num.is-warn {
    color: var(--status-running);
}

.model-chip {
    gap: 8px;
}

.model-badge {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--status-running);
    background: var(--running-tint);
    border-radius: 999px;
    padding: 1px 8px;
}

.model-badge.ok {
    color: var(--status-success);
    background: var(--success-tint);
}

/* 已停用（智能检索关闭，模型未加载） */
.model-badge.off {
    color: var(--ink-faint);
    background: var(--soft);
}

/* 模型入口按钮（stat-chip 基类 + 可点击态） */
.model-btn {
    cursor: pointer;
    border: 1px solid transparent;
    font: inherit;
    color: var(--ink);
    transition:
        border-color var(--dur-fast) var(--ease-motion),
        background var(--dur-fast) var(--ease-motion);
}

.model-btn:hover {
    border-color: var(--line-strong);
    background: var(--soft);
}

.model-chip-icon {
    width: 15px;
    height: 15px;
    color: var(--accent);
    flex: none;
}

/* 模型详情弹窗 */
.model-detail-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: 62vh;
    overflow-y: auto;
}

.model-detail-card {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 14px 16px;
    background: var(--card);
}

.md-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
}

.md-role {
    font-size: 12px;
    font-weight: 600;
    color: var(--accent);
}

.md-name {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    margin-bottom: 6px;
}

.md-size {
    font-size: 11px;
    font-weight: 400;
    color: var(--ink-soft);
}

.md-desc {
    margin: 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.md-path {
    margin-top: 8px;
    font-size: 10.5px;
    color: var(--ink-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ---------- 双 tab 切换 ---------- */
.kb-tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--soft);
    border-radius: var(--radius-sm);
    padding: 4px;
    margin-bottom: 14px;
}

.kb-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-soft);
    background: transparent;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion);
}

.kb-tab:hover {
    color: var(--ink);
}

.kb-tab.is-active {
    background: var(--card);
    border-color: var(--line);
    color: var(--ink);
}

.kb-tab-icon {
    width: 16px;
    height: 16px;
}

/* 页签计数（跳过文件数量），无描边药丸 */
.kb-tab-count {
    font-family: var(--font-mono);
    font-size: 10.5px;
    line-height: 1;
    padding: 2px 6px;
    border-radius: 999px;
    background: var(--running-tint);
    color: var(--status-running);
}

.kb-pane {
    min-width: 0;
}

/* ---------- 语义检索 ---------- */
/* 检索条：统一填充底（inset），聚焦时转面板色 + 蓝色描边 */
.search-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    background: var(--surface-inset);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 6px 8px 6px 12px;
    margin-bottom: 14px;
    transition:
        border-color var(--dur-fast) var(--ease-motion),
        background var(--dur-fast) var(--ease-motion);
}

.search-bar:focus-within {
    border-color: var(--accent);
    background: var(--board);
}

.filter-item {
    width: 110px;
    flex-shrink: 0;
}

/* ---------- 内容匹配选项行（只在内容匹配方式下出现） ---------- */
.grep-options {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin: -6px 0 14px;
}

/* 选项开关药丸：未开启为软底灰字，开启为强调色淡底 */
.opt-chip {
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--soft);
    color: var(--ink-soft);
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion);
}

.opt-chip:hover {
    color: var(--ink);
    border-color: var(--ink-faint);
}

.opt-chip.is-on {
    background: var(--accent-pale);
    border-color: var(--accent);
    color: var(--accent);
    font-weight: 600;
}

.grep-hint {
    font-size: 11px;
    color: var(--ink-faint);
}

.search-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
}

.search-icon {
    position: absolute;
    left: 10px;
    top: 50%;
    transform: translateY(-50%);
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    pointer-events: none;
}

/* 输入框融入检索条本身：透明底、透明描边，聚焦反馈由 .search-bar:focus-within 承担 */
.search-field,
.search-field:focus {
    padding-left: 32px;
    padding-right: 32px;
    border-color: transparent;
    background: transparent;
    box-shadow: none;
}

/* 检索进行中的旋转指示（输入框右侧） */
.search-spinner {
    position: absolute;
    right: 10px;
    top: 50%;
    width: 16px;
    height: 16px;
    color: var(--accent);
    pointer-events: none;
    animation: search-spin var(--dur-base) var(--ease-motion) infinite;
}

/* 检索指示旋转动画（translateY 保持垂直居中，仅绕自身旋转） */
@keyframes search-spin {
    from {
        transform: translateY(-50%) rotate(0deg);
    }
    to {
        transform: translateY(-50%) rotate(360deg);
    }
}

/* ---------- 检索结果 ---------- */
.result-panel {
    margin-bottom: 16px;
}

.result-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.result-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
}

.result-count {
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
}

/* ---------- 内容匹配结果（文件分组 + 行级命中） ---------- */
.grep-mode-badge {
    background: var(--accent-pale);
    color: var(--accent);
}

.grep-scan-meta {
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
}

.hit-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.hit-card {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 14px 16px;
}

.hit-top {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
    min-width: 0;
}

.score-badge {
    font-family: var(--font-mono);
    color: var(--accent);
    background: var(--accent-pale);
    flex-shrink: 0;
}

/* 混合检索命中来源标记（semantic / keyword / both） */
.match-badge {
    flex-shrink: 0;
    background: var(--chip-bg);
}

/* 文件元信息召回标记（中性灰，区别于来源标记） */
.meta-badge {
    color: var(--ink-soft);
}

/* 重排徽章：智能检索（亮绿底，醒目） */
.rerank-badge.is-on {
    color: var(--success);
    background: var(--success-tint);
}

.match-semantic {
    color: var(--accent);
}

.match-keyword {
    color: var(--running);
}

.match-both {
    color: var(--success);
}

.hit-file {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.hit-detail {
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hit-preview {
    flex: 1 1 100%;
    margin: 4px 0 0;
    color: var(--ink-soft);
    font-size: 11px;
    line-height: 1.5;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hit-open {
    margin-left: auto;
    flex-shrink: 0;
}

.hit-text-wrap {
    min-width: 0;
}

.hit-text {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
    word-break: break-word;
    white-space: pre-wrap;
}

.hit-toggle {
    margin-top: 6px;
    padding: 0;
    border: none;
    background: none;
    font-size: 11px;
    color: var(--accent);
    cursor: pointer;
    transition: color var(--dur-fast) var(--ease-motion);
}

.hit-toggle:hover {
    color: var(--accent-deep);
}

/* ---------- 相似文件结果（弹窗内列表） ---------- */
.similar-count {
    margin: 0 0 8px;
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
}

.similar-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.similar-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
    min-width: 0;
}

/* 操作按钮不可收缩、文字不换行，空间不足时由文件名 / 路径的省略号吸收，避免按钮被挤成竖排 */
.similar-item .btn {
    flex-shrink: 0;
    white-space: nowrap;
}

.similar-name {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink);
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.similar-path {
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ---------- 文件列表 ---------- */
.file-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

/* 滚动分页底部：加载更多按钮 / 全部加载完成提示（哨兵即此容器） */
.list-foot {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 52px;
    padding: 8px 0 4px;
}

.list-end {
    font-size: 11.5px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
}

.file-card {
    display: flex;
    align-items: center;
    gap: 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 14px 16px;
    /* 长列表离屏卡片跳过布局与绘制（滚动分页加载上千条时保持顺滑） */
    content-visibility: auto;
    contain-intrinsic-size: auto 74px;
}

.file-card.is-selected {
    border-color: var(--accent);
    background: var(--accent-pale);
}

.file-checkbox {
    width: 16px;
    height: 16px;
    accent-color: var(--accent);
    cursor: pointer;
    flex-shrink: 0;
}

.file-checkbox:disabled {
    cursor: not-allowed;
    opacity: 0.35;
}

.file-main {
    flex: 1;
    min-width: 0;
    cursor: pointer;
}

.file-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.file-name {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.file-meta {
    display: flex;
    gap: 10px;
    font-size: 11px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
    margin-top: 3px;
}

.file-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

/* 跳过原因（跳过文件页）：单行省略，悬停查看完整原因 */
.skip-reason {
    margin: 4px 0 0;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--ink-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ---------- 状态徽章语义（无描边药丸） ---------- */
.badge.kb-not_indexed {
    color: var(--ink-soft);
}

.badge.kb-indexed {
    color: var(--status-success);
    background: var(--success-tint);
}

.badge.kb-stale {
    color: var(--status-running);
    background: var(--running-tint);
}

/* 已跳过：更浅的中性灰，与「未索引」区分，暗示未参与向量化 */
.badge.kb-skipped {
    color: var(--ink-faint);
}

/* 仅元信息：已索引但只覆盖文件名 / 表结构（表格数据、超大文件），蓝色提示范围受限 */
.badge.kb-meta {
    color: var(--accent);
    background: var(--accent-pale);
}

/* 文档转换失败：红色，与「需重新转换」的琥珀色区分 */
.badge.kb-failed {
    color: var(--danger);
    background: var(--danger-tint);
}

/* 转换失败原因：单行省略，悬停查看完整错误 */
.convert-error {
    margin: 4px 0 0;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--danger);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ---------- 确认弹窗 ---------- */
.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink);
}

.confirm-hint {
    margin: 8px 0 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* ---------- 加载 / 空状态 ---------- */
.loading-hint {
    text-align: center;
    font-size: 12px;
    color: var(--ink-faint);
    padding: 40px 0;
}

.retry-search {
    display: block;
    margin: -22px auto 24px;
}

.empty-wrap {
    min-height: 120px;
}

/* ---------- 功能说明 ---------- */
.help-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.help-item {
    display: flex;
    align-items: flex-start;
    gap: 10px;
}

.help-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-sm);
    background: var(--accent-pale);
    color: var(--accent);
    flex-shrink: 0;
}

.help-ico-icon {
    width: 16px;
    height: 16px;
}

.help-text {
    min-width: 0;
    padding-top: 1px;
}

.help-title {
    margin: 0;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink);
}

.help-sub {
    margin: 1px 0 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
}
</style>
