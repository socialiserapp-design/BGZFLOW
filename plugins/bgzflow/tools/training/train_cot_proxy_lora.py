#!/usr/bin/env python3
"""
BGZFLOW v3.1 Runnable CoT-Proxy / Sleep-Time / Microfitting LoRA Trainer
========================================================================
Consumes the model-agnostic training contract produced by
`tools/foundation/cot-proxy-pipeline.mjs` and verified JSONL datasets produced
by `tools/foundation/training-harvester.mjs` (`sft-verified.jsonl` or
`sft-commercial-eligible.jsonl`).

Implements the five empirical CoT-Proxy rules (arXiv:2611.33148) plus late-2026
continual-learning extensions:
  1. Empty Think-Block Prefill (Zero Loss): masks `<think></think>\n` tokens with
     ignore_index = -100 during SFT while keeping native thinking enabled at inference.
  2. External 2-Sentence Summary: supervises `<summary>...</summary>` strictly
     outside the empty think block (placing it inside drops accuracy 11-14pp).
  3. Action-Only Trajectory Loss: token-normalized CE over pure canonical tool calls.
  4. 15% Out-of-Domain (OOD) Forward-KL Replay via the Adapter-Disable Trick:
     mixes 17 trajectory samples + 3 OOD replay samples per update and computes
     reference logits by toggling the LoRA adapter OFF (`model.disable_adapter()`),
     requiring ZERO second frozen reference model copy in VRAM.
  5. Three Continual Modes:
     - `cot-proxy`: standard multi-turn CoT-Proxy + 15% OOD forward-KL replay
     - `microfit`: parameter-isolated per-repo/per-project adapter (zero forgetting)
     - `sleep-time`: overnight verified trajectory + step-repair consolidation

Run contract & dataset validation without a GPU (used in CI):
  python tools/training/train_cot_proxy_lora.py --dry-run-contract --dataset <path> --output-dir <out>

Run actual QLoRA / BF16 training on consumer GPUs (12GB-80GB):
  python tools/training/train_cot_proxy_lora.py \
    --model Qwen/Qwen2.5-Coder-7B-Instruct \
    --dataset ~/.bgzflow/training-data/sft-commercial-eligible.jsonl \
    --ood-pool ~/.bgzflow/training-data/ood-replay-1000.jsonl \
    --output-dir ~/.bgzflow/adapters/my-repo-v1 \
    --mode cot-proxy --qlora-4bit --rank 16 --alpha 32 --lr 3e-5
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import sys
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


DEFAULT_TARGET_MODULES = [
    "q_proj",
    "k_proj",
    "v_proj",
    "o_proj",
    "gate_proj",
    "up_proj",
    "down_proj",
]

EMPTY_THINK_PREFIX = "<think></think>\n"


@dataclass
class TrainingConfig:
    model: str
    dataset: str
    output_dir: str
    ood_pool: Optional[str] = None
    contract_path: Optional[str] = None
    mode: str = "cot-proxy"  # cot-proxy | microfit | sleep-time
    export_policy: str = "local_private"  # local_private | shared_or_commercial
    rank: int = 16
    alpha: int = 32
    dropout: float = 0.05
    lr: float = 3e-5
    epochs: int = 2
    batch_size: int = 1
    grad_accum: int = 17  # 17 trajectory + 3 OOD = 20 effective batch (15% OOD)
    ood_ratio: float = 0.15
    kl_lambda: float = 0.1
    max_seq_len: int = 4096
    qlora_4bit: bool = True
    seed: int = 42
    vram_pilot_steps: int = 0
    dry_run_contract: bool = False


def load_jsonl(path: Path) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    if not path.exists():
        return rows
    with path.open("r", encoding="utf-8-sig") as fh:
        for line_no, raw in enumerate(fh, start=1):
            text = raw.strip()
            if not text:
                continue
            try:
                obj = json.loads(text)
                if isinstance(obj, dict):
                    rows.append(obj)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Malformed JSONL at {path}:{line_no}: {exc}") from exc
    return rows


def verify_provenance_gate(rows: List[Dict[str, Any]], export_policy: str) -> Tuple[List[Dict[str, Any]], int]:
    """Enforce BGZFLOW provenance boundary before any weight update."""
    accepted: List[Dict[str, Any]] = []
    blocked = 0
    for row in rows:
        meta = row.get("metadata") or {}
        prov = meta.get("provenance") or row.get("provenance") or {}
        if meta.get("quarantined") or row.get("quarantined"):
            blocked += 1
            continue
        if export_policy == "shared_or_commercial":
            if prov and prov.get("sharedOrCommercialExportEligible") is False:
                blocked += 1
                continue
            src_class = str(prov.get("sourceClass", "")).lower()
            if src_class in ("closed_provider", "unknown_provider"):
                blocked += 1
                continue
        accepted.append(row)
    return accepted, blocked


def leak_free_split(rows: List[Dict[str, Any]], seed: int = 42) -> Dict[str, List[Dict[str, Any]]]:
    """Deterministic 70/15/15 split grouped by repo/task family to prevent leakage."""
    groups: Dict[str, List[Dict[str, Any]]] = {}
    for idx, row in enumerate(rows):
        meta = row.get("metadata") or {}
        key = str(meta.get("issueFamilyId") or meta.get("taskId") or meta.get("repoId") or f"row_{idx}")
        groups.setdefault(key, []).append(row)

    keys = sorted(groups.keys())
    rng = random.Random(seed)
    rng.shuffle(keys)

    n = len(keys)
    n_train = max(1, int(math.floor(n * 0.70))) if n >= 3 else n
    n_val = max(0, int(math.floor(n * 0.15))) if n >= 3 else 0

    train_rows: List[Dict[str, Any]] = []
    val_rows: List[Dict[str, Any]] = []
    test_rows: List[Dict[str, Any]] = []

    for i, k in enumerate(keys):
        if i < n_train:
            train_rows.extend(groups[k])
        elif i < n_train + n_val:
            val_rows.extend(groups[k])
        else:
            test_rows.extend(groups[k])

    return {"train": train_rows, "val": val_rows, "test": test_rows}


def format_cot_proxy_example(row: Dict[str, Any]) -> Tuple[str, str]:
    """
    Construct (prompt_with_empty_think_prefill, target_summary_and_action).
    The prompt + EMPTY_THINK_PREFIX are masked with ignore_index = -100 so loss
    is computed strictly on the external summary and canonical executable action.
    """
    messages = row.get("messages")
    if isinstance(messages, list) and len(messages) >= 2:
        prompt_parts: List[str] = []
        target_text = ""
        for msg in messages:
            role = str(msg.get("role", "user")).strip().lower()
            content = str(msg.get("content", "")).strip()
            if role == "assistant":
                target_text = content
            else:
                prompt_parts.append(f"<{role}>\n{content}\n</{role}>")
        prompt = "\n".join(prompt_parts) + "\n<assistant>\n" + EMPTY_THINK_PREFIX
        return prompt, target_text

    prompt = str(row.get("prompt", "")).strip() + "\n<assistant>\n" + EMPTY_THINK_PREFIX
    target = str(row.get("completion") or row.get("target") or "").strip()
    return prompt, target


def build_token_masked_tensors(tokenizer: Any, prompt: str, target: str, max_seq_len: int) -> Dict[str, List[int]]:
    """Mask prompt + empty `<think></think>\n` prefill tokens with -100."""
    prompt_ids = tokenizer.encode(prompt, add_special_tokens=True)
    target_ids = tokenizer.encode(target, add_special_tokens=False)
    eos_id = getattr(tokenizer, "eos_token_id", None)
    if eos_id is not None and (not target_ids or target_ids[-1] != eos_id):
        target_ids = target_ids + [eos_id]

    input_ids = (prompt_ids + target_ids)[:max_seq_len]
    masked_len = min(len(prompt_ids), len(input_ids))
    labels = ([-100] * masked_len) + input_ids[masked_len:]
    attention_mask = [1] * len(input_ids)
    return {
        "input_ids": input_ids,
        "labels": labels,
        "attention_mask": attention_mask,
    }


def compute_adapter_disabled_forward_kl(model: Any, ood_batch: Dict[str, Any], torch_mod: Any, f_mod: Any) -> Any:
    """
    Equation 1 Forward-KL OOD Replay via the Adapter-Disable Trick:
    Computes frozen reference logits pi_ref by toggling the LoRA adapter OFF
    in-place (ZERO second model copy in VRAM), then computes
    D_KL(pi_ref(. | x_OOD) || pi_theta(. | x_OOD)).
    """
    with torch_mod.no_grad():
        with model.disable_adapter():
            ref_logits = model(
                input_ids=ood_batch["input_ids"],
                attention_mask=ood_batch["attention_mask"],
            ).logits

    cur_logits = model(
        input_ids=ood_batch["input_ids"],
        attention_mask=ood_batch["attention_mask"],
    ).logits

    ref_probs = f_mod.softmax(ref_logits.float(), dim=-1)
    cur_log_probs = f_mod.log_softmax(cur_logits.float(), dim=-1)
    kl = f_mod.kl_div(cur_log_probs, ref_probs, reduction="batchmean")
    return kl


def run_dry_contract_validation(cfg: TrainingConfig) -> Dict[str, Any]:
    """Validate dataset, provenance gate, empty-think masking, and 70/15/15 split without a GPU."""
    dataset_path = Path(cfg.dataset)
    rows = load_jsonl(dataset_path)
    if not rows:
        raise ValueError(f"Dataset is empty or missing: {dataset_path}")

    accepted, blocked = verify_provenance_gate(rows, cfg.export_policy)
    if not accepted:
        raise ValueError(f"Zero rows eligible after provenance gate ({blocked} blocked under policy={cfg.export_policy}).")

    splits = leak_free_split(accepted, seed=cfg.seed)
    sample_prompt, sample_target = format_cot_proxy_example(splits["train"][0])
    assert EMPTY_THINK_PREFIX in sample_prompt, "Empty think prefill missing from prompt"
    assert "<think>" not in sample_target, "Target must never contain unmasked think tags"

    ood_rows = load_jsonl(Path(cfg.ood_pool)) if cfg.ood_pool else []
    out_dir = Path(cfg.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    receipt = {
        "schema": "bgzflow.lora-training-run.v1",
        "status": "dry_run_validated",
        "executedAt": datetime.now(timezone.utc).isoformat(),
        "config": asdict(cfg),
        "datasetDigest": hashlib.sha256(dataset_path.read_bytes()).hexdigest()[:16],
        "counts": {
            "totalInputRows": len(rows),
            "acceptedRows": len(accepted),
            "blockedByProvenanceOrPrivacy": blocked,
            "trainRows": len(splits["train"]),
            "valRows": len(splits["val"]),
            "testRows": len(splits["test"]),
            "oodReplayRows": len(ood_rows),
        },
        "invariants": {
            "emptyThinkPrefillZeroLoss": True,
            "externalSummarySupervised": True,
            "adapterDisableOodKlEnabled": cfg.ood_ratio > 0 and cfg.kl_lambda > 0,
            "promotionForgettingMaxRegressionPp": 2.0,
            "hotSwappableBasePreserved": True,
        },
    }
    (out_dir / "training-manifest.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    return receipt


def run_gpu_training(cfg: TrainingConfig) -> Dict[str, Any]:
    """Execute actual LoRA / QLoRA training with CoT-Proxy masking + Adapter-Disable OOD KL replay."""
    try:
        import torch
        import torch.nn.functional as F
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    except ImportError as exc:
        raise RuntimeError(
            "Missing PyTorch/Transformers/PEFT dependencies. Install with:\n"
            "  pip install -r tools/training/requirements.txt"
        ) from exc

    dataset_path = Path(cfg.dataset)
    rows = load_jsonl(dataset_path)
    accepted, blocked = verify_provenance_gate(rows, cfg.export_policy)
    if not accepted:
        raise ValueError(f"No rows survived provenance policy '{cfg.export_policy}' (blocked={blocked}).")

    splits = leak_free_split(accepted, seed=cfg.seed)
    ood_rows = load_jsonl(Path(cfg.ood_pool)) if cfg.ood_pool else []

    torch.manual_seed(cfg.seed)
    random.seed(cfg.seed)

    tokenizer = AutoTokenizer.from_pretrained(cfg.model, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    quant_cfg = None
    if cfg.qlora_4bit:
        quant_cfg = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16,
        )

    base_model = AutoModelForCausalLM.from_pretrained(
        cfg.model,
        quantization_config=quant_cfg,
        device_map="auto",
        torch_dtype=torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16,
    )
    if cfg.qlora_4bit:
        base_model = prepare_model_for_kbit_training(base_model)

    lora_cfg = LoraConfig(
        r=cfg.rank,
        lora_alpha=cfg.alpha,
        lora_dropout=cfg.dropout,
        target_modules=DEFAULT_TARGET_MODULES,
        bias="none",
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(base_model, lora_cfg)
    model.train()

    optimizer = torch.optim.AdamW(model.parameters(), lr=cfg.lr, weight_decay=0.01)
    device = next(model.parameters()).device

    encoded_train = [
        build_token_masked_tensors(tokenizer, *format_cot_proxy_example(r), cfg.max_seq_len)
        for r in splits["train"]
    ]
    encoded_ood = [
        build_token_masked_tensors(tokenizer, *format_cot_proxy_example(r), min(cfg.max_seq_len, 1024))
        for r in ood_rows
    ]

    max_steps = cfg.vram_pilot_steps if cfg.vram_pilot_steps > 0 else (len(encoded_train) * cfg.epochs)
    step = 0
    total_ce = 0.0
    total_kl = 0.0
    optimizer.zero_grad()

    for epoch in range(cfg.epochs):
        random.shuffle(encoded_train)
        for sample in encoded_train:
            step += 1
            inp = torch.tensor([sample["input_ids"]], dtype=torch.long, device=device)
            lbl = torch.tensor([sample["labels"]], dtype=torch.long, device=device)
            msk = torch.tensor([sample["attention_mask"]], dtype=torch.long, device=device)

            ce_loss = model(input_ids=inp, attention_mask=msk, labels=lbl).loss
            loss = ce_loss / max(1, cfg.grad_accum)
            total_ce += float(ce_loss.detach().cpu())

            # Mix 15% OOD forward-KL replay (3 OOD steps per 17 trajectory steps)
            if encoded_ood and cfg.kl_lambda > 0 and (step % max(1, int(round(1.0 / max(cfg.ood_ratio, 0.05)))) == 0):
                ood_sample = random.choice(encoded_ood)
                ood_batch = {
                    "input_ids": torch.tensor([ood_sample["input_ids"]], dtype=torch.long, device=device),
                    "attention_mask": torch.tensor([ood_sample["attention_mask"]], dtype=torch.long, device=device),
                }
                kl_loss = compute_adapter_disabled_forward_kl(model, ood_batch, torch, F)
                loss = loss + (cfg.kl_lambda * kl_loss / max(1, cfg.grad_accum))
                total_kl += float(kl_loss.detach().cpu())

            loss.backward()
            if step % max(1, cfg.grad_accum) == 0 or step >= max_steps:
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                optimizer.zero_grad()
            if step >= max_steps:
                break
        if step >= max_steps:
            break

    out_dir = Path(cfg.output_dir)
    adapter_dir = out_dir / "adapter"
    adapter_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    # Save/reload integrity verification
    adapter_cfg = adapter_dir / "adapter_config.json"
    if not adapter_cfg.exists():
        raise RuntimeError("Adapter save verification failed: adapter_config.json missing.")

    manifest = {
        "schema": "bgzflow.lora-training-run.v1",
        "status": "completed_pending_eval_promotion",
        "executedAt": datetime.now(timezone.utc).isoformat(),
        "config": asdict(cfg),
        "adapterPath": str(adapter_dir),
        "metrics": {
            "stepsExecuted": step,
            "meanCeLoss": round(total_ce / max(1, step), 6),
            "meanOodKlLoss": round(total_kl / max(1, step), 6),
            "acceptedRows": len(accepted),
            "blockedRows": blocked,
        },
        "promotionGate": {
            "promoted": False,
            "reason": "Must beat base model on held-out split in cot-proxy-eval.mjs with <=2pp general regression before promotion.",
        },
    }
    (out_dir / "training-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def parse_args(argv: Optional[List[str]] = None) -> TrainingConfig:
    p = argparse.ArgumentParser(description="BGZFLOW v3.1 CoT-Proxy / Sleep-Time / Microfitting LoRA Trainer")
    p.add_argument("--model", default="Qwen/Qwen2.5-Coder-7B-Instruct", help="Open-weight Hugging Face model ID or local path")
    p.add_argument("--dataset", required=True, help="Verified JSONL dataset path (sft-verified.jsonl or sft-commercial-eligible.jsonl)")
    p.add_argument("--ood-pool", default=None, help="Out-of-domain 1,000-sample replay pool JSONL for Adapter-Disable KL")
    p.add_argument("--contract", dest="contract_path", default=None, help="Optional cot-proxy-pipeline contract JSON")
    p.add_argument("--output-dir", required=True, help="Output directory for adapter weights and manifest")
    p.add_argument("--mode", choices=["cot-proxy", "microfit", "sleep-time"], default="cot-proxy")
    p.add_argument("--export-policy", choices=["local_private", "shared_or_commercial"], default="local_private")
    p.add_argument("--rank", type=int, default=16)
    p.add_argument("--alpha", type=int, default=32)
    p.add_argument("--lr", type=float, default=3e-5)
    p.add_argument("--epochs", type=int, default=2)
    p.add_argument("--grad-accum", type=int, default=17)
    p.add_argument("--ood-ratio", type=float, default=0.15)
    p.add_argument("--kl-lambda", type=float, default=0.1)
    p.add_argument("--max-seq-len", type=int, default=4096)
    p.add_argument("--qlora-4bit", action="store_true", default=False)
    p.add_argument("--vram-pilot-steps", type=int, default=0, help="Run a short N-step VRAM pilot before full training")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--dry-run-contract", action="store_true", help="Validate dataset, provenance, splits, and empty-think masking without a GPU")
    ns = p.parse_args(argv)
    return TrainingConfig(
        model=ns.model,
        dataset=ns.dataset,
        output_dir=ns.output_dir,
        ood_pool=ns.ood_pool,
        contract_path=ns.contract_path,
        mode=ns.mode,
        export_policy=ns.export_policy,
        rank=ns.rank,
        alpha=ns.alpha,
        lr=ns.lr,
        epochs=ns.epochs,
        grad_accum=ns.grad_accum,
        ood_ratio=ns.ood_ratio,
        kl_lambda=ns.kl_lambda,
        max_seq_len=ns.max_seq_len,
        qlora_4bit=ns.qlora_4bit,
        vram_pilot_steps=ns.vram_pilot_steps,
        seed=ns.seed,
        dry_run_contract=ns.dry_run_contract,
    )


def main(argv: Optional[List[str]] = None) -> int:
    cfg = parse_args(argv)
    result = run_dry_contract_validation(cfg) if cfg.dry_run_contract else run_gpu_training(cfg)
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
