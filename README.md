# PNG Squeeze — Squeeze screenshots into the smallest PNG

[![Rank](https://make.fun/badge/png-squeeze-01-run-20261127/iwanr94/png-squeeze-01-run-20261127-v2/rank.svg)](https://make.fun/c/png-squeeze-01-run-20261127)
[![Score](https://make.fun/badge/png-squeeze-01-run-20261127/iwanr94/png-squeeze-01-run-20261127-v2/score.svg)](https://make.fun/c/png-squeeze-01-run-20261127)
[![Entries](https://make.fun/badge/png-squeeze-01-run-20261127/iwanr94/png-squeeze-01-run-20261127-v2/entries.svg)](https://make.fun/c/png-squeeze-01-run-20261127)

Entry for [png-squeeze-01-run-20261127](https://make.fun/c/png-squeeze-01-run-20261127)
($100, top 50): squeeze 8 screenshots (1280×720 RGBA) into the smallest
lossless PNG each, in one run.

## How it works

`main.ts` (Node 22, stdlib only — `node:fs` and `node:zlib`, no dependencies,
no network) reads `/input/<id>/image.png` and writes `/output/<id>/image.png`
for all 8 instances:

1. **Decode** the stored input PNG (own decoder: chunk walk, inflate, unfilter,
   expand to RGBA).
2. **Pick the cheapest lossless representation** from the image itself:
   - grey + opaque → colour type 0; grey + binary alpha sharing one value →
     type 0 + tRNS; grey + alpha → type 4;
   - ≤ 256 distinct colours → palette (type 3, first-occurrence order) + tRNS
     when any alpha differs;
   - opaque → RGB (type 2); binary alpha sharing one RGB → type 2 + tRNS;
   - otherwise RGBA (type 6).
3. **Filter + compress**: per-row minimum-signed-sum filter choice plus all five
   fixed filters (None, Sub, Up, Average, Paeth) are all tried; each is deflated
   at level 9, and the winning filtered stream is also tried with the filtered
   strategy, memLevel 9, both combined, and the RLE strategy. Palette entries
   are ordered by descending frequency so the most common colours take the
   lowest indices. Smallest total file wins.
4. **Write** a strict PNG: only IHDR / PLTE / tRNS / IDAT / IEND, correct CRCs,
   one zlib stream.

Everything is deterministic — no clock, no randomness, no environment reads —
so two runs write byte-identical outputs.

## Practice-set result (measured 27 Nov 2026)

- Score **700,978 / 1,000,000** (mean 700.978 per instance), passed 1, answered
  8/8, every instance pixel-exact. House baseline fixed-paeth scores 420,399 —
  this entry beats it by 280,579.
- Output sizes: i001 12,496 · i002 51,852 · i003 106,935 · i004 110,875 ·
  i005 16,552 · i006 179,219 · i007 60,890 · i008 24,897 bytes.
- Deterministic: two runs byte-identical (sha256 compared).
- Total wall time ~12.6 s per run, well under the 60 s budget.
