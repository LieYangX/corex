# 来源与许可（CoreX 本地副本）

本目录为 **laya-ts** 的本地固定副本（vendor），供 CoreX 浏览器操作的本地决策层（Laya）离线使用。

- 上游仓库：https://github.com/NandhaKishorM/laya （`laya-ts/` 目录）
- 上游版本：`laya-ts/package.json` version 0.1.0（main 分支，2026-09-25 抓取）
- 许可：Apache-2.0（见同目录 `LICENSE`，版权归 Nandakishor M / Convai Innovations）
- 本地改动：仅两处适配宿主工程 `noUnusedLocals` 严格检查（不影响运行时行为）——
  `src/common.ts` 的 `buildQuestionPrefix` 未使用参数 `maxLen` 更名 `_maxLen`；
  `src/shortlist.ts` 的 `sims.map((s, i) => i)` 未使用参数 `s` 更名 `_`。
- 用途：`Agent.load(本地模型目录)` 加载 `encoder.onnx` + `head.onnx` + `tokenizer.json` + `rl_agent_config.json`，
  经 `src/main/laya/laya-worker.ts`（utilityProcess）执行类型化决策（choice / noul / score）。

> 模型权重（convaiinnovations/laya）不随本目录分发，由用户在「智能体设置 → 浏览器」导入
> `laya-model.zip`（ONNX 导出产物）到 `data/models/laya-model/`。
