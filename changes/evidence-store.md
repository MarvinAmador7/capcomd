Kind: feature

# CHANGELOG

- `capcomd doctor` ends with one line saying how much disk the evidence of verifications takes:
  `evidence: 412 MB in 1,930 blobs, 38 runs; oldest 2026-11-21` (also in `notes` with `--json`). Nothing writes
  evidence yet, so until verifications record it the line says `evidence: 0 B in 0 blobs, 0 runs`.
