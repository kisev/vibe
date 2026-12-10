# Tasks

## 1. The budget

- [x] 1.1 In `scripts/ocr_gate.py` count the commits of `base..head`, pass `ocr review` a per-round `--timeout` of 15 minutes plus two per commit past the first five, and keep the gate's deadline one minute past ocr's total budget. Verify with `uv run scripts/ocr_gate_test.py`: one unpushed commit is reviewed with `--timeout 15`, seven with `--timeout 19`, `review_minutes` answers 15, 15 and 45 for 1, 5 and 20 commits, and a review that hits the deadline refuses with `review NOT run` naming the timeout.
- [x] 1.2 Name the growing budget in `docs/how-to/check-your-change.md`. Verify `task lint:md` passes on the file.

## Workflow follow-up

- `openspec verify`, then archive once every task above is checked.
