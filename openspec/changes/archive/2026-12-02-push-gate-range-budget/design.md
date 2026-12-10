# Design

## Budget

`ocr review --timeout` is a per-round budget that ocr multiplies by the effort's rounds (low/medium/high = 1/2/3). The gate passes `review_minutes(commits) = 15 + 2 × max(commits − 5, 0)`, counted with `git rev-list --count base..head`, and keeps its own deadline one minute past ocr's total (`minutes × rounds + 1`). A one-commit push is unchanged at 15 minutes; a twenty-commit range gets 45 minutes per round, 136 minutes in all.

The count comes from the same `base..head` range the review covers, so a branch sharing its commits with another is budgeted by what its own range carries. When the count cannot be read the range is budgeted as one commit: a short budget that refuses is the fail-closed direction.

## Why not smaller pushes

Smaller pushes remain the cheaper way to work — the cache makes each range's verdict reusable — but the gate cannot depend on them: a release line is cut from a long range, and a push that was forbidden for days is reviewed once when it is finally allowed. The gate's contract is that everything unpushed is reviewed before it leaves; the budget must let that review finish.

## Alternatives

- A flat 45-minute budget for every range: a stalled provider would hold a one-commit push for 45 minutes per round instead of 15.
- Basing the budget on the diff size rather than the commit count: review time tracks the number of review subtasks, which ocr derives from the files, but that is only known after the preview; the commit count is known before and tracks the subtasks closely enough.
