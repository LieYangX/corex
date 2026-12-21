# Laya 模型制备（浏览器操作本地决策模型）

浏览器操作的决策层使用 [Laya](https://huggingface.co/convaiinnovations/laya)（ConvAI Innovations 开源的
非自回归「System One」决策模型，Apache-2.0）。模型权重与 ONNX 产物**不随代码库分发**（体积大、
需 Python 转换），克隆仓库后按本文制备一次即可（int8 产物约 270MB）。

## 用哪个 checkpoint（重要）

浏览器决策**必须使用官方微调版**：零样本版在浏览器决策上不可用（官方诊断与实测一致——元素 top-1 ≈ 0.10，
强烈偏向第一个选项，需要特定微调）：

| checkpoint | 规模 | 浏览器决策表现 |
| --- | --- | --- |
| `cklxx/laya-browser` → **`v10s`（推荐）** | 322M 多语言（mmBERT） | 元素 top-1 0.63 / 操作 0.89 / 真实任务 62%，每步 17-23ms |
| `cklxx/laya-browser` → `v10` | 421M 英文（ModernBERT） | 元素 0.66 / 操作 0.88，每步 41-50ms |
| `convaiinnovations/laya` → `multilingual` | 322M 多语言（官方零样本） | 浏览器决策不可用（仅备查） |

推荐命令：

```bash
npm run laya:prepare -- --repo cklxx/laya-browser --model v10s --install
```

## 一键制备（推荐）

前置：Python 3.10+ 及依赖（仅制备机器需要；运行应用的机器无需 Python）：

```bash
python -m pip install laya onnx onnxruntime -i https://pypi.tuna.tsinghua.edu.cn/simple
```

```bash
npm run laya:prepare              # 下载 → 导出 → 量化 → 打包（release-models/laya-model.zip）
npm run laya:prepare -- --install # 额外安装到 data/models/laya-model 与 %APPDATA%/CoreX/data/models/laya-model
npm run laya:smoke                # 运行时冒烟（onnxruntime-node + 官方 TS 引擎，验证可加载可推理）
```

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--repo <id>` | 权重仓库，默认 `convaiinnovations/laya`；浏览器决策用 `cklxx/laya-browser` |
| `--model <子目录>` | 仓库内 checkpoint 子目录，默认 `multilingual`；微调版用 `v10s` / `v10` / `v11s` |
| `--skip-quantize` | 跳过 int8，直接使用 fp32 产物（约 1.3GB，精度最高） |
| `--force` | 忽略已有产物强制重跑（默认幂等跳过） |
| `--hf-endpoint <url>` | 权重镜像，默认 `https://hf-mirror.com`（等价环境变量 `HF_MIRROR`） |
| `--skip-runtime-verify` | 跳过 onnxruntime-node 运行时校验 |
| `--work-dir <dir>` | 工作目录，默认 `data/laya-export` |

## 流水线步骤

| 步骤 | 脚本 | 说明 |
| --- | --- | --- |
| 1. 下载 + 导出 | `export_onnx.py`（上游官方） | 从 HuggingFace 拉取权重（走 `HF_ENDPOINT` 镜像）→ torch 导出 `encoder.onnx`（文本编码器）+ `head.onnx`（决策头），并做 torch vs ONNX 误差 ≤1e-4 校验（16/512 两个序列长度、batch 1/2） |
| 2. 量化 | `quantize_int8.py`（本目录） | encoder 动态 int8（head 仅 ~15M 参数保留 fp32）；用 32 个随机样本对比 fp32/int8 全链路：隐层最大误差、决策 logits 最大误差、argmax 一致率；一致率 <95% 严格模式退出，指标写入 `parity.json` |
| 3. 组装 | `prepare-laya-model.mjs` | 固定文件名：`encoder.onnx` / `head.onnx` / `tokenizer.json` / `rl_agent_config.json`（+ `parity.json`；大图导出的 external data 如 `encoder.onnx.data` 会一并打包）；微调 checkpoint 的 `head_max_len_train` 自动归一为 `head_max_len`（TS 引擎构造时读取） |
| 4. 打包 | 同上（Compress-Archive） | `release-models/laya-model.zip`，zip 内保留 `laya-model/` 顶层目录 |
| 5. 安装 | 同上（`--install`） | 落位开发目录（项目根 `data/models/laya-model`）与打包应用数据目录（`%APPDATA%/CoreX/data/models/laya-model`）；应用内也可「智能体设置 → 浏览器 → 导入模型」选择 zip |

## 产物与目录

```
data/laya-export/               # 工作目录（gitignored）
  onnx-fp32/                    # 原始导出（encoder.onnx 约 1.2GB + head.onnx）
  onnx-int8/                    # 量化产物 + parity.json
  laya-model/                   # 组装后的最终模型（打包源）
release-models/laya-model.zip   # 分发包（gitignored）
```

运行时模型位置：`data/models/laya-model/`（开发：项目根 `data/`；打包：`%APPDATA%/CoreX/data/`）。
应用侧由 `src/main/laya/laya.service.ts` 托管：懒启动 utilityProcess 推理 → 空闲自动卸载。

## 常见问题

- **下载慢 / 失败**：默认走 `hf-mirror.com`；可 `--hf-endpoint` 换其它镜像，或提前设置 `HF_ENDPOINT`。
- **Windows 符号链接告警**：脚本已设 `HF_HUB_DISABLE_SYMLINKS_WARNING=1`（HF 缓存回退为复制，不影响结果）。
- **torch 太大**：`pip install` 默认装 CPU 版（Windows 约 200MB）；不要自行添加 CUDA 源。
- **量化一致率低**：查看 `parity.json`；低于 95% 时量化脚本非零退出，可改用 `--skip-quantize` 出 fp32 包。
- **重跑幂等**：各步骤已存在产物会跳过（跳过前校验「必需文件齐全」，上次中断的残留会自动完整重跑），`--force` 强制重跑；换 checkpoint（repo / 子目录变化）由来源指纹自动识别并完整重跑；重跑不会重复下载（HF 缓存复用）。
- **决策质量实测**（`npm run laya:eval`，10 个合成用例 × 三种语言）：v10s 目标准确率——英文 100%（8/8）、中文 75%、混合（英文目标 + 中文页面）75%；操作准确率 60%~70%；`DONE` / `BLOCKED` 与 `SELECT` 偏弱。结论：**goal 用英文**（工具描述已内置该建议）；`DONE` 依赖代码验证、敏感操作有代码层关键词确认、连续无进展自动停止（护栏见 `decision.ts` / `executor.ts`）。
- **external data**：fp32 / head 大图导出会拆出 `encoder.onnx.data`（约 1.2GB）伴随文件，打包与安装**必须随附**，缺了 ONNX 会话会加载失败；int8 量化为单文件（默认路径不受影响）。
- **模型文件清单**：`encoder.onnx` / `head.onnx` / `tokenizer.json` / `rl_agent_config.json` 缺一不可，
  与 `src/main/laya/laya-model.ts` 的安装校验保持一致；调整清单时两处同步。
