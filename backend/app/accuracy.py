"""Compare OCR output with ground-truth text.

Three measures:
- CER: character edit distance / ground-truth characters (order-sensitive).
- WER: word edit distance / ground-truth words (order-sensitive).
- Word precision / recall / F1 as a multiset (order-insensitive). OCR reading
  order on invoices with columns often differs from how a human transcribes,
  so this shows whether the words were read at all, independent of order.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter

from rapidfuzz.distance import Levenshtein

_PUNCT = re.compile(r"[^\w\s]", re.UNICODE)


def normalize(text: str, case_insensitive: bool, ignore_punct: bool) -> str:
    text = unicodedata.normalize("NFKC", text or "")
    if case_insensitive:
        text = text.casefold()
    if ignore_punct:
        text = _PUNCT.sub(" ", text)
    return text


def _cer_text(text: str, ignore_ws: bool) -> str:
    if ignore_ws:
        return "".join(text.split())
    # Collapse runs of whitespace to one space so line-break vs space is not an error.
    return " ".join(text.split())


def compare(hyp: str, gt: str, opts: dict) -> dict:
    ci = opts.get("acc_case_insensitive", True)
    ip = opts.get("acc_ignore_punctuation", False)
    iw = opts.get("acc_ignore_whitespace", False)
    h = normalize(hyp, ci, ip)
    g = normalize(gt, ci, ip)

    hc, gc = _cer_text(h, iw), _cer_text(g, iw)
    char_edits = Levenshtein.distance(hc, gc)

    hw, gw = h.split(), g.split()
    word_edits = Levenshtein.distance(hw, gw)

    hcnt, gcnt = Counter(hw), Counter(gw)
    tp = sum((hcnt & gcnt).values())
    precision = tp / len(hw) if hw else (1.0 if not gw else 0.0)
    recall = tp / len(gw) if gw else 1.0
    f1 = 2 * precision * recall / (precision + recall) if (precision + recall) else 0.0

    return {
        "gt_chars": len(gc),
        "gt_words": len(gw),
        "char_edits": char_edits,
        "word_edits": word_edits,
        "cer": char_edits / len(gc) if gc else (0.0 if not hc else 1.0),
        "wer": word_edits / len(gw) if gw else (0.0 if not hw else 1.0),
        "word_precision": precision,
        "word_recall": recall,
        "word_f1": f1,
    }
