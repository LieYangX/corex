/**
 * word-extractor 类型声明
 * 该包未发布 @types，按实际导出补充最小类型：
 * 用于从老版 Word(.doc) 二进制文件提取文本，产物再转成 Markdown。
 */
declare module 'word-extractor' {
    /** 提取出的 Word 文档内容（按部件提供视图） */
    interface WordDocument {
        /** 正文内容（老版 .doc 返回段落数组，新版 .docx 返回字符串） */
        getBody(): string | string[]
        /** 页眉内容 */
        getHeaders(): string | string[]
        /** 页脚内容 */
        getFooters(): string | string[]
    }

    /**
     * Word 文档提取器（纯 JS，无原生依赖）
     */
    export default class WordExtractor {
        /**
         * 从文件路径或 Buffer 提取 Word 文档内容
         *
         * @param source 文件路径（.doc / .docx）或文件 Buffer
         * @returns 提取结果
         */
        extract(source: string | Buffer): Promise<WordDocument>
    }
}
