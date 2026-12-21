"""Laya ONNX 编码器 int8 动态量化 + 一致性校验

用法：
    python scripts/laya-export/quantize_int8.py --src <fp32 目录> --out <int8 目录> [--strict]

- 对 encoder.onnx 做动态 int8 量化（权重）；head.onnx 仅约 15M 参数（~60MB），保持 fp32
- 用同一批随机输入对比 fp32 / int8 全链路（encoder → head）：
  隐层最大绝对误差、决策 logits 最大绝对误差、每标记 argmax 一致率
- 一致率 ≥ 95% 视为通过（--strict 时低于阈值以退出码 1 结束）
- 结果写入 <out>/parity.json（随模型目录分发，便于追溯）
"""
import argparse
import json
import os
import shutil

import numpy as np


def build_session(path):
    """创建 CPU ONNX Runtime 会话。"""
    import onnxruntime as ort

    return ort.InferenceSession(path, providers=["CPUExecutionProvider"])


def read_vocab_size(src_dir):
    """从 tokenizer.json 读取词表大小（失败时回退 250000）。"""
    try:
        with open(os.path.join(src_dir, "tokenizer.json"), encoding="utf-8") as f:
            data = json.load(f)
        vocab = data.get("model", {}).get("vocab")
        if isinstance(vocab, dict) and vocab:
            return min(len(vocab), 250000)
    except Exception:
        pass
    return 250000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--src", required=True, help="fp32 ONNX 目录（encoder.onnx / head.onnx）")
    parser.add_argument("--out", required=True, help="int8 输出目录")
    parser.add_argument("--samples", type=int, default=32, help="随机样本数（默认 32）")
    parser.add_argument("--seq-len", type=int, default=192, help="随机序列长度上限（默认 192）")
    parser.add_argument("--strict", action="store_true", help="一致率低于 95% 时失败退出")
    args = parser.parse_args()

    from onnxruntime.quantization import QuantType, quantize_dynamic

    os.makedirs(args.out, exist_ok=True)
    src_enc = os.path.join(args.src, "encoder.onnx")
    out_enc = os.path.join(args.out, "encoder.onnx")
    if not os.path.isfile(src_enc):
        raise SystemExit("缺少 fp32 encoder.onnx：%s" % src_enc)

    print("[量化] 动态 int8 量化 encoder.onnx（权重）…")
    quantize_dynamic(src_enc, out_enc, weight_type=QuantType.QInt8)
    # head 与非权重文件原样复制（head 体积小，保留 fp32 精度；大图可能带 external data 伴随文件）
    for name in ("head.onnx", "head.onnx.data", "tokenizer.json", "rl_agent_config.json"):
        src = os.path.join(args.src, name)
        if os.path.isfile(src):
            shutil.copy(src, os.path.join(args.out, name))

    print("[量化] 一致性校验（fp32 vs int8，%d 个随机样本）…" % args.samples)
    fp32_enc = build_session(src_enc)
    int8_enc = build_session(out_enc)
    head = build_session(os.path.join(args.out, "head.onnx"))
    vocab_size = read_vocab_size(args.src)
    rng = np.random.RandomState(20260925)

    hidden_diffs = []
    logit_diffs = []
    agree = 0
    total = 0
    for _ in range(args.samples):
        length = int(8 + rng.randint(0, args.seq_len))
        input_ids = rng.randint(3, vocab_size, size=(1, length)).astype(np.int64)
        attention_mask = np.ones((1, length), dtype=np.int64)
        hidden_fp32 = fp32_enc.run(
            None, {"input_ids": input_ids, "attention_mask": attention_mask}
        )[0]
        hidden_int8 = int8_enc.run(
            None, {"input_ids": input_ids, "attention_mask": attention_mask}
        )[0]
        hidden_diffs.append(float(np.abs(hidden_fp32 - hidden_int8).max()))
        marker_pos = np.array([[min(1, length - 1), min(2, length - 1)]], dtype=np.int64)
        marker_mask = np.array([[True, True]])
        qtype = np.array([[0]], dtype=np.int64)
        head_args = {
            "marker_pos": marker_pos,
            "marker_mask": marker_mask,
            "qtype": qtype,
            "attention_mask": attention_mask,
        }
        logits_fp32 = head.run(None, {"hidden_states": hidden_fp32.astype(np.float32), **head_args})[0]
        logits_int8 = head.run(None, {"hidden_states": hidden_int8.astype(np.float32), **head_args})[0]
        logit_diffs.append(float(np.abs(logits_fp32 - logits_int8).max()))
        for row_fp32, row_int8 in zip(logits_fp32[0], logits_int8[0]):
            if int(np.argmax(row_fp32)) == int(np.argmax(row_int8)):
                agree += 1
            total += 1

    metrics = {
        "quant": "int8-dynamic (encoder only; head fp32)",
        "samples": args.samples,
        "hidden_max_abs_diff": max(hidden_diffs),
        "logits_max_abs_diff": max(logit_diffs),
        "argmax_agreement": agree / max(total, 1),
    }
    print(json.dumps(metrics, indent=2, ensure_ascii=False))
    with open(os.path.join(args.out, "parity.json"), "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2)

    if metrics["argmax_agreement"] < 0.95 and args.strict:
        raise SystemExit(
            "一致性校验未通过：argmax 一致率 %.3f < 0.95" % metrics["argmax_agreement"]
        )
    print("[量化] 完成：%s" % args.out)


if __name__ == "__main__":
    main()
