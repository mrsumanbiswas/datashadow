"""Train, quantise and export the on-device name and employer tagger.

A character-level bidirectional GRU: every character of a narration gets one of three
tags (nothing sensitive, a person's name, an employer). It is tiny on purpose, so it can
run in a browser worker with no ML runtime. The script reports span-level precision and
recall on evaluation sets whose names, employers and formats were never seen in training,
before and after int8 quantisation, and against the names-list baseline.

  .venv/bin/python ner/train.py --data out/ner --out ../web/public/model/tagger.json
"""
import argparse
import base64
import json
import math
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from gen.ner import _load_gazetteer  # noqa: E402

TAGS = "OPG"
CHARS = [chr(c) for c in range(32, 127)]
STOI = {c: i + 2 for i, c in enumerate(CHARS)}  # 0 = padding, 1 = unknown


def encode(text):
    return [STOI.get(c, 1) for c in text]


def load(path):
    with open(path) as f:
        return [json.loads(l) for l in f]


class Tagger(nn.Module):
    def __init__(self, vocab, emb=32, hid=64, layers=2):
        super().__init__()
        self.emb = nn.Embedding(vocab, emb, padding_idx=0)
        self.rnn = nn.GRU(emb, hid, num_layers=layers, bidirectional=True, batch_first=True)
        self.out = nn.Linear(2 * hid, len(TAGS))

    def forward(self, x):
        h, _ = self.rnn(self.emb(x))
        return self.out(h)


def batches(rows, size, rng, shuffle):
    idx = list(range(len(rows)))
    if shuffle:
        rng.shuffle(idx)
    for i in range(0, len(idx), size):
        chunk = [rows[j] for j in idx[i:i + size]]
        n = max(len(r["text"]) for r in chunk)
        x = torch.zeros(len(chunk), n, dtype=torch.long)
        y = torch.full((len(chunk), n), -100, dtype=torch.long)
        for k, r in enumerate(chunk):
            ids = encode(r["text"])
            if shuffle:  # train only: replace a few characters with "unknown" so it cannot lean on exact spellings
                ids = [1 if rng.random() < 0.04 else i for i in ids]
            x[k, :len(r["text"])] = torch.tensor(ids)
            y[k, :len(r["tags"])] = torch.tensor([TAGS.index(c) for c in r["tags"]])
        yield x, y


def spans(tags, cls):
    out, start = [], None
    for i, c in enumerate(tags + "O"):
        if c == cls and start is None:
            start = i
        elif c != cls and start is not None:
            out.append((start, i))
            start = None
    return out


def quiet_rate(gold_tags, pred_tags):
    """Of the narrations with nothing sensitive in them, how many the model left completely alone."""
    clean = [i for i, g in enumerate(gold_tags) if set(g) == {"O"}]
    quiet = sum(1 for i in clean if set(pred_tags[i]) == {"O"})
    return {"clean_lines": len(clean), "left_quiet": quiet, "rate": round(quiet / len(clean), 4) if clean else 1.0}


def coverage(gold_tags, pred_tags):
    """What matters for masking: how much of each sensitive span is covered, and how much
    masking lands on ordinary text. A span counts as covered only if every character is."""
    spans_total = spans_covered = gold_chars = covered_chars = pred_chars = over_chars = 0
    for g, p in zip(gold_tags, pred_tags):
        for cls in "PG":
            for a, b in spans(g, cls):
                spans_total += 1
                spans_covered += all(p[i] != "O" for i in range(a, b))
                gold_chars += b - a
                covered_chars += sum(p[i] != "O" for i in range(a, b))
        pred_chars += sum(c != "O" for c in p)
        over_chars += sum(p[i] != "O" and g[i] == "O" for i in range(len(g)))
    return {"spans": spans_total, "fully_covered": spans_covered,
            "span_coverage": round(spans_covered / spans_total, 4) if spans_total else 1.0,
            "char_recall": round(covered_chars / gold_chars, 4) if gold_chars else 1.0,
            "overreach": round(over_chars / pred_chars, 4) if pred_chars else 0.0}


def span_scores(gold_tags, pred_tags):
    """Exact-match span precision, recall and F1 per class, over a list of pairs."""
    res = {}
    for cls in "PG":
        tp = fp = fn = 0
        for g, p in zip(gold_tags, pred_tags):
            gs, ps = set(spans(g, cls)), set(spans(p, cls))
            tp += len(gs & ps); fp += len(ps - gs); fn += len(gs - ps)
        prec = tp / (tp + fp) if tp + fp else 1.0
        rec = tp / (tp + fn) if tp + fn else 1.0
        res[cls] = {"tp": tp, "fp": fp, "fn": fn, "precision": round(prec, 4), "recall": round(rec, 4),
                    "f1": round(2 * prec * rec / (prec + rec), 4) if prec + rec else 0.0}
    return res


# ---------------------------------------------------------------- numpy inference
# The same arithmetic the browser runs, so quantised accuracy and test vectors are exact.

def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def gru_direction(x, W, reverse, prefix, hid):
    wi, wh = W[f"weight_ih_{prefix}"], W[f"weight_hh_{prefix}"]
    bi, bh = W[f"bias_ih_{prefix}"], W[f"bias_hh_{prefix}"]
    T = x.shape[0]
    h = np.zeros(hid, dtype=np.float32)
    out = np.zeros((T, hid), dtype=np.float32)
    order = range(T - 1, -1, -1) if reverse else range(T)
    for t in order:
        gi = wi @ x[t] + bi
        gh = wh @ h + bh
        r = sigmoid(gi[:hid] + gh[:hid])
        z = sigmoid(gi[hid:2 * hid] + gh[hid:2 * hid])
        n = np.tanh(gi[2 * hid:] + r * gh[2 * hid:])
        h = (1 - z) * n + z * h
        out[t] = h
    return out


def forward_np(W, text, hid, layers):
    x = W["emb.weight"][encode(text)]
    for l in range(layers):
        fwd = gru_direction(x, W, False, f"l{l}", hid)
        bwd = gru_direction(x, W, True, f"l{l}_reverse", hid)
        x = np.concatenate([fwd, bwd], axis=1)
    return x @ W["out.weight"].T + W["out.bias"]


def predict_np(W, text, hid, layers):
    return "".join(TAGS[i] for i in forward_np(W, text, hid, layers).argmax(1))


def quantise(W):
    q, deq = {}, {}
    for k, v in W.items():
        scale = float(np.abs(v).max()) / 127.0 or 1.0
        qi = np.clip(np.round(v / scale), -127, 127).astype(np.int8)
        q[k] = (qi, scale)
        deq[k] = (qi.astype(np.float32) * scale)
    return q, deq


# --------------------------------------------------------------- names-list baseline

def gazetteer_tags(text, names):
    tags = ["O"] * len(text)
    i = 0
    while i < len(text):
        if text[i].isupper():
            j = i
            while j < len(text) and text[j].isupper():
                j += 1
            if j - i >= 2 and text[i:j] in names:
                for k in range(i, j):
                    tags[k] = "P"
            i = j
        else:
            i += 1
    return "".join(tags)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="out/ner")
    ap.add_argument("--out", default="../web/public/model/tagger.json")
    ap.add_argument("--metrics", default="../eval/results/tagger.json")
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--hid", type=int, default=64)
    ap.add_argument("--emb", type=int, default=32)
    ap.add_argument("--layers", type=int, default=2)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--pos-weight", type=float, default=2.0, help="loss weight of the name and employer tags against nothing: higher favours recall")
    ap.add_argument("--limit", type=int, default=0, help="use only this many training rows (smoke test)")
    ap.add_argument("--eval-limit", type=int, default=3000)
    ap.add_argument("--checkpoint", default="out/ner/model.pt")
    ap.add_argument("--resume", action="store_true", help="skip training and load the saved checkpoint")
    a = ap.parse_args()

    torch.manual_seed(a.seed)
    rng = random.Random(a.seed)
    torch.set_num_threads(os.cpu_count() or 4)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"device: {device}", flush=True)
    data = {n: load(os.path.join(a.data, n + ".jsonl")) for n in ["train", "val", "test_reserved", "test_formats"]}
    if a.limit:
        data["train"] = data["train"][:a.limit]

    model = Tagger(len(CHARS) + 2, a.emb, a.hid, a.layers).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"parameters: {n_params:,}")
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
    steps = a.epochs * math.ceil(len(data["train"]) / 256)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=3e-3, total_steps=steps)
    # Names and employers are the minority class, so weight them up a little.
    loss_fn = nn.CrossEntropyLoss(ignore_index=-100, weight=torch.tensor([1.0, a.pos_weight, a.pos_weight]).to(device))

    t0 = time.time()
    if a.resume:
        model.load_state_dict(torch.load(a.checkpoint, map_location=device))
        print(f"loaded {a.checkpoint}")
    for epoch in range(0 if a.resume else a.epochs):
        model.train()
        total, count = 0.0, 0
        for x, y in batches(data["train"], 256, rng, True):
            x, y = x.to(device), y.to(device)
            opt.zero_grad()
            loss = loss_fn(model(x).reshape(-1, len(TAGS)), y.reshape(-1))
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            total += loss.item(); count += 1
        print(f"epoch {epoch + 1}/{a.epochs}  loss {total / count:.4f}  {time.time() - t0:.0f}s", flush=True)

    model = model.cpu()  # everything below (quantising, the numpy reference) runs on the CPU
    # Save right away: a crash in anything below must never cost the trained weights.
    if not a.resume:
        os.makedirs(os.path.dirname(a.checkpoint) or ".", exist_ok=True)
        torch.save(model.state_dict(), a.checkpoint)
        print(f"saved {a.checkpoint}", flush=True)

    # ---- quantise, then evaluate the quantised model (the one that ships)
    # PyTorch names the GRU tensors "rnn.weight_ih_l0"; the browser reads them without the prefix.
    W = {k.replace("rnn.", ""): v.detach().numpy().astype(np.float32) for k, v in model.state_dict().items()}
    q, deq = quantise(W)

    # sanity: numpy arithmetic matches torch on the float weights
    model.eval()
    probe = data["val"][0]["text"]
    with torch.no_grad():
        t_logits = model(torch.tensor([encode(probe)])).numpy()[0]
    diff = float(np.abs(t_logits - forward_np(W, probe, a.hid, a.layers)).max())
    print(f"numpy vs torch max logit difference: {diff:.2e}")
    assert diff < 1e-3, "the numpy forward pass does not match torch"

    names = set(_load_gazetteer())
    metrics = {"parameters": n_params, "epochs": a.epochs, "hidden": a.hid, "layers": a.layers, "sets": {}}
    for name in ["val", "test_reserved", "test_formats"]:
        rows = data[name][:a.eval_limit]
        gold = [r["tags"] for r in rows]
        float_pred = [predict_np(W, r["text"], a.hid, a.layers) for r in rows]
        quant_pred = [predict_np(deq, r["text"], a.hid, a.layers) for r in rows]
        gaz_pred = [gazetteer_tags(r["text"], names) for r in rows]
        upper = [i for i, r in enumerate(rows) if r["text"] == r["text"].upper()]
        sel = lambda xs: [xs[i] for i in upper]
        metrics["sets"][name] = {
            "narrations": len(rows),
            "model_float": span_scores(gold, float_pred),
            "model_int8": span_scores(gold, quant_pred),
            "model_coverage": coverage(gold, quant_pred),
            "model_quiet": quiet_rate(gold, quant_pred),
            "names_list_quiet": quiet_rate(gold, gaz_pred),
            "names_list": span_scores(gold, gaz_pred),
            "names_list_coverage": coverage(gold, gaz_pred),
            "uppercase_only": {
                "narrations": len(upper),
                "model_int8": span_scores(sel(gold), sel(quant_pred)),
                "names_list": span_scores(sel(gold), sel(gaz_pred)),
            },
        }
        m, g = metrics["sets"][name]["model_int8"], metrics["sets"][name]["names_list"]
        c = metrics["sets"][name]["model_coverage"]
        print(f"{name:14s} int8  person P {m['P']['precision']:.3f} R {m['P']['recall']:.3f} | employer P {m['G']['precision']:.3f} R {m['G']['recall']:.3f}"
              f" | covered {c['span_coverage']:.3f} chars {c['char_recall']:.3f} overreach {c['overreach']:.3f}   || names list person R {g['P']['recall']:.3f}"
              f" | quiet {metrics['sets'][name]['model_quiet']['rate']:.3f}")

    # ---- export
    tensors = {}
    for k, (qi, scale) in q.items():
        tensors[k] = {"shape": list(qi.shape), "scale": scale, "data": base64.b64encode(qi.tobytes()).decode()}
    probes = ["UPI/ZYGMUNT/zygmunt@ybl/123456789", "NEFT ASTRA LABS PVT LTD SALARY", "ZOMATO ORDER 9981", "DR MEERA CLINIC",
              "UPI-RAHUL KUMAR-RAHULK@YBL-YESB0YBLUPI-412345678901-PAYMENT", "SALARY BLUEPINE DIGITAL NOV", "ATM WDL KOCHI 4821",
              "upi/priya/priya@okaxis/1", "Neft/Landlord Kavish/Rent Nov"]
    vectors = []
    for t in probes:
        lg = forward_np(deq, t, a.hid, a.layers)
        vectors.append({"text": t, "tags": "".join(TAGS[i] for i in lg.argmax(1)), "logits_first": [[round(float(v), 4) for v in row] for row in lg[:3]]})
    model_json = {"version": 1, "tags": TAGS, "chars": "".join(CHARS), "embedding": a.emb, "hidden": a.hid, "layers": a.layers,
                  "tensors": tensors, "vectors": vectors}
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(model_json, f, separators=(",", ":"))
    size = os.path.getsize(a.out)
    metrics["file_bytes"] = size
    os.makedirs(os.path.dirname(a.metrics) or ".", exist_ok=True)
    with open(a.metrics, "w") as f:
        json.dump(metrics, f, indent=1)
        f.write("\n")
    print(f"wrote {a.out} ({size:,} bytes) and {a.metrics}")


if __name__ == "__main__":
    main()
