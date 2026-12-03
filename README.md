# nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Erica-Chan/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Erica-Chan/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver in pure TypeScript, no dependencies. Exact
line solving by forward/backward dynamic programming over all placements of a
line's blocks, propagation to a fixed point, probing (try each unknown cell
both ways), then depth-first search that branches on a whole line when it has
few consistent placements, otherwise on one cell of the most constrained line.
All budgets are counted in work (line solves and search nodes), never in
wall-clock time, so two runs write the same bytes.

Practice set (kit): **600,000** (6 of 10 puzzles solved; the house baseline
line-guess 1.0.0 scores 200,000). Three self-generated sets from the kit
generator: 500,000 / 600,000 / 500,000 (baseline: 300,000 / 400,000 / 300,000).
Whole practice set runs in ~8 s of the 60 s wall budget. Repo is 24,665 bytes.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads every `puzzle.txt` under the input dir (`/input/<id>/puzzle.txt` in the
grader) and writes `/output/<id>/solution.txt`: one line a row, `#` filled and
`.` empty.

## How it works

- `solver.ts` — the solver: `solveLine` weighs every placement of a line's
  clue against the cells already known (forward/backward DP, `O(blocks x
  length)`) and forces the cells all placements agree on; `propagate` runs
  that to a fixed point with dirty flags; `probe` tries each unknown cell
  both ways; `dfs` searches with placement branching and seeded randomized
  restarts under a fixed node budget.
- `main.ts` — the entrypoint: reads the puzzles, solves each under its node
  budget (scaled by area), writes the solutions.

The approach is the established one used by pbnsolve, nonogram-solver and
LalaFrogKK (line solving + probing + backtracking); the code here is written
from scratch.

---

<sub>Entered on [make.fun](https://make.fun/?ref=96p1ekwa&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
