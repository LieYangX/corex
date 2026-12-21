/** 检索高级参数定义，按使用环节分组。 */
export interface RetrievalField {
    label: string
    path: string
    desc: string
    min: number
    max: number
    step: number
}

/** 同一检索环节的参数组。 */
export interface RetrievalFieldGroup {
    name: string
    items: RetrievalField[]
}

export const retrievalGroups: RetrievalFieldGroup[] = [
    {
        name: '改写（门控）',
        items: [
            {
                label: '改写触发长度',
                path: 'rewriteTriggerLen',
                min: 5,
                max: 20,
                step: 1,
                desc: '查询长度超过该值才交给改写模型（flan-t5），短查询改写收益低，直接走原查询。'
            },
            {
                label: '口语化触发阈值',
                path: 'rewriteOralThreshold',
                min: 15,
                max: 40,
                step: 1,
                desc: '查询口语化得分 ≥ 该值时触发改写——日常口语提问与正式书面表达差距最大，最受益于改写。'
            },
            {
                label: '改写相似度下限',
                path: 'rewriteSimilarityMin',
                min: 0.45,
                max: 0.7,
                step: 0.05,
                desc: '改写结果与原查询的语义余弦相似度低于该值则弃用改写，绝不「带病」检索。'
            },
            {
                label: '惰性改写阈值',
                path: 'rewriteLazyThreshold',
                min: 0,
                max: 50,
                step: 1,
                desc: '原查询已召回 ≥ 该值条结果时跳过改写重查（结果充足就不再多算一遍）；0 = 关闭惰性，总是补改写查询。'
            }
        ]
    },
    {
        name: '召回（双路过滤）',
        items: [
            {
                label: '向量相似度下限',
                path: 'vectorSimilarityMin',
                min: 0.35,
                max: 0.75,
                step: 0.05,
                desc: '向量路候选的余弦相似度下限（SQL 层过滤），低于该值的候选在融合前直接淘汰——防语义远距噪声进入排名。'
            },
            {
                label: '关键词质量门（term 数）',
                path: 'keywordQualityGate',
                min: 1,
                max: 5,
                step: 1,
                desc: '命中查询关键词的 term 数 ≥ 该值才允许进入融合；多 term 命中的候选语义更强，可抗「碰词垃圾」。'
            },
            {
                label: '关键词 BM25 分位门',
                path: 'keywordBM25Quantile',
                min: 0,
                max: 0.5,
                step: 0.05,
                desc: 'BM25 分位在该查询结果集前 N 的候选放行（分位门取相对排名，避绝对分无意义）；值越大放行越宽。'
            }
        ]
    },
    {
        name: '融合（W-RRF）',
        items: [
            {
                label: '向量路融合权重',
                path: 'fuseWeights.vector',
                min: 0.5,
                max: 1.5,
                step: 0.05,
                desc: '双路融合时向量路的权重系数：融合分 = Σ 权重 ÷ (rrfK + 名次)。调高可让语义命中更占优。'
            },
            {
                label: '关键词路融合权重',
                path: 'fuseWeights.keyword',
                min: 0.3,
                max: 1.5,
                step: 0.05,
                desc: '双路融合时关键词路的权重系数，默认低于向量路（0.85）：关键词命中作补强、不作主判据。'
            }
        ]
    },
    {
        name: '重排（三因子加权）',
        items: [
            {
                label: '相关度权重 α',
                path: 'weights.model',
                min: 0.6,
                max: 0.8,
                step: 0.05,
                desc: '三因子加权分中语义相关度（模型打分或 RRF 兜底）的占比；α + β + γ 必须恒为 1。'
            },
            {
                label: '时间权重 β',
                path: 'weights.time',
                min: 0.15,
                max: 0.25,
                step: 0.05,
                desc: '三因子加权分中「文件新近度」的占比——新改动的文件获得更高基础分。'
            },
            {
                label: '点击权重 γ',
                path: 'weights.click',
                min: 0.05,
                max: 0.15,
                step: 0.05,
                desc: '三因子加权分中「用户点击反馈」的占比；硬性 ≤ 0.15，防点击污染语义排序。'
            },
            {
                label: '时间半衰期（天）',
                path: 'halfLifeDays',
                min: 15,
                max: 90,
                step: 1,
                desc: '文件修改时间每过 N 天，时间分衰减为一半——控制新近度权重衰减速度。'
            },
            {
                label: '时间因子封底',
                path: 'timeFloor',
                min: 0,
                max: 0.5,
                step: 0.05,
                desc: '时间分最低保留该值：旧文件仍有基础竞争力，抑制「整目录变新把旧草稿全压下去」的副作用。'
            },
            {
                label: '点击衰减半衰期（天）',
                path: 'clickHalfLifeDays',
                min: 30,
                max: 365,
                step: 1,
                desc: '点击计数每过 N 天半衰衰减，远期点击随时间失去权重，只留近期真实热度。'
            },
            {
                label: '语义带阈值',
                path: 'relBand',
                min: 0,
                max: 0.2,
                step: 0.01,
                desc: '相邻候选语义差距 ≤ 该值划入同一语义带：带内按三因子微调、带间顺序锁定；0 = 纯语义序。'
            },
            {
                label: '语义带宽上限',
                path: 'bandCap',
                min: 0.05,
                max: 0.5,
                step: 0.05,
                desc: '带内首尾跨度上限，阻止高分候选链式贪心全部挤进同一带，保留分带结构。'
            }
        ]
    },
    {
        name: '分块（向量化前置）',
        items: [
            {
                label: '分块大小（字符）',
                path: 'chunkSize',
                min: 200,
                max: 1000,
                step: 50,
                desc: '文档切块的字符数；改动后需重新向量化（知识库自动维护会处理）。'
            },
            {
                label: '分块重叠（字符）',
                path: 'chunkOverlap',
                min: 0,
                max: 300,
                step: 10,
                desc: '相邻块之间重叠的字符数（句界回卷），防止语义在块边界处被切断。'
            },
            {
                label: '父段上限（字符）',
                path: 'parentMaxLen',
                min: 1000,
                max: 8000,
                step: 500,
                desc: '父段上下文的字符上限——命中块可回溯到含上下文的父段展开，回答更完整。'
            }
        ]
    },
    {
        name: '缓存（结果复用）',
        items: [
            {
                label: '语义缓存命中阈值',
                path: 'semanticCacheThreshold',
                min: 0.9,
                max: 0.99,
                step: 0.01,
                desc: '新查询与缓存查询的语义相似度 ≥ 该值才复用缓存结果；阈值越高越保守，防「问不同问题却命中」。'
            },
            {
                label: '语义缓存容量（条）',
                path: 'semanticCacheMax',
                min: 50,
                max: 1000,
                step: 50,
                desc: '语义缓存最多保存的查询数，超出按 LRU 淘汰（仅吸收同义反复提问的重复计算）。'
            }
        ]
    }
]
