// Nonogram solver core: exact line solving by forward/backward dynamic
// programming, propagation to a fixed point, probing, and depth-first search.
//
// Established approach (the family pbnsolve / nonogram-solver / LalaFrogKK use):
// every line is solved exactly against its clue by weighing all placements that
// fit the cells already known; cells every placement agrees on are forced.
// When propagation stalls, the search branches — on a whole line when that line
// has few consistent placements, otherwise on one cell of the most constrained
// line — and propagates again. All budgets are counted in work (line solves and
// search nodes), never in wall-clock time, so two runs write the same bytes.
//
// This module has no side effects; main.ts is the thin driver that reads
// puzzle.txt files and writes solution.txt files.
export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

export interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

export function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

// ---------------------------------------------------------------------------
// Scratch buffers, reused across line solves so the search allocates nothing
// in its hot loop. Single-threaded use only.
// ---------------------------------------------------------------------------
export interface Scratch {
  dpCount: Float64Array;
  emptyBefore: Int32Array;
  filledBefore: Int32Array;
  fwd: Uint8Array;
  bwd: Uint8Array;
  canEmpty: Uint8Array;
  fillMark: Int32Array;
  rowBuf: Int8Array;
  rowOut: Int8Array;
  colBuf: Int8Array;
  colOut: Int8Array;
  rowDirty: Uint8Array;
  colDirty: Uint8Array;
}

export function makeScratch(maxLen: number, maxBlocks: number): Scratch {
  return {
    dpCount: new Float64Array((maxBlocks + 1) * (maxLen + 1)),
    emptyBefore: new Int32Array(maxLen + 1),
    filledBefore: new Int32Array(maxLen + 1),
    fwd: new Uint8Array((maxBlocks + 1) * (maxLen + 1)),
    bwd: new Uint8Array((maxBlocks + 1) * (maxLen + 2)),
    canEmpty: new Uint8Array(maxLen),
    fillMark: new Int32Array(maxLen + 1),
    rowBuf: new Int8Array(maxLen),
    rowOut: new Int8Array(maxLen),
    colBuf: new Int8Array(maxLen),
    colOut: new Int8Array(maxLen),
    rowDirty: new Uint8Array(maxLen),
    colDirty: new Uint8Array(maxLen),
  };
}

// ---------------------------------------------------------------------------
// Line solving
//
// solveLine(line, clue, out, s): every placement of clue's blocks consistent
// with line's known cells is weighed. out[i] becomes FILLED / EMPTY where all
// of them agree, UNKNOWN where they differ. Returns false when no placement
// fits. O(clue.length * line.length), using prefix sums over the known cells.
// ---------------------------------------------------------------------------
export function solveLine(line: Int8Array, clue: number[], out: Int8Array, s: Scratch): boolean {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, fwd, bwd, canEmpty, fillMark } = s;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  // fwd[j * (L + 1) + i]: blocks 0..j-1 fit inside cells [0, i).
  const W1 = L + 1;
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    fwd[base] = 0;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const st = i - len;
      if (!ok && st >= 0 && emptyBefore[i] - emptyBefore[st] === 0) {
        if (j === 1) ok = fwd[st] === 1;
        else ok = st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j * (L + 2) + i]: blocks j..k-1 fit inside cells [i, L).
  const W2 = L + 2;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    // bwd[j][L] is read (a block ending at the line's end) but the loop below
    // never writes it: with reused scratch it would hold a stale value, so
    // set it here. No block fits in an empty suffix.
    bwd[base + L] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  for (let c = 0; c < L; c++) canEmpty[c] = 0;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  for (let c = 0; c <= L; c++) fillMark[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let st = 0; st + len <= L; st++) {
      if (emptyBefore[st + len] - emptyBefore[st] !== 0) continue;
      const left = j === 0 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[j * W1 + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right =
        j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count a line's consistent placements, stopping above `cap` (cap + 1 means "more").
// Reuses scratch.dpCount and scratch.emptyBefore; no allocation.
export function countPlacements(line: Int8Array, clue: number[], cap: number, s: Scratch): number {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = s.emptyBefore;
  for (let i = 0; i < L; i++) emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
  const W = L + 1;
  const dp = s.dpCount;
  let seen = 0;
  for (let i = 0; i <= L; i++) {
    if (i > 0 && line[i - 1] === FILLED) seen = 1;
    dp[i] = seen ? 0 : 1;
  }
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 0; i <= L; i++) {
      let add = 0;
      const st = i - len;
      if (st >= 0 && emptyBefore[i] - emptyBefore[st] === 0) {
        if (j === 1) add = dp[st];
        else if (st >= 1 && line[st - 1] !== FILLED) add = dp[prev + st - 1];
      }
      const carry = i > 0 && line[i - 1] !== FILLED ? dp[base + i - 1] : 0;
      dp[base + i] = Math.min(cap + 1, carry + add);
    }
  }
  return dp[k * W + L];
}

// Enumerate a line's consistent placements (only called when the count is small).
export function enumPlacements(line: Int8Array, clue: number[], out: Int8Array[]): void {
  const L = line.length;
  const k = clue.length;
  const cur = new Int8Array(L).fill(EMPTY);
  const rec = (j: number, pos: number): void => {
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      // A placement is only valid when it covers every cell the line knows
      // filled and fills no cell the line knows empty: the separator cells
      // beside a block are forced empty, and a placement that leaves a known
      // filled cell uncovered (or overwrites one) is not a placement at all.
      for (let i = 0; i < L; i++) {
        if (line[i] === FILLED && cur[i] !== FILLED) return;
        if (line[i] === EMPTY && cur[i] !== EMPTY) return;
      }
      out.push(cur.slice());
      return;
    }
    const len = clue[j]!;
    let rest = 0;
    for (let t = j + 1; t < k; t++) rest += clue[t]! + 1;
    for (let st = pos; st + len + rest <= L; st++) {
      if (st > pos && line[st - 1] === FILLED) break;
      let ok = true;
      for (let i = st; i < st + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      for (let i = pos; i < st; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) continue;
      for (let i = st; i < st + len; i++) cur[i] = FILLED;
      rec(j + 1, st + len + 1);
      for (let i = st; i < st + len; i++) cur[i] = EMPTY;
    }
  };
  rec(0, 0);
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point on grid (changed in place).
// Returns 'solved' | 'stuck' | 'contradiction'. Counts line solves in work.n.
// dirtyRows / dirtyCols optionally seed which lines are re-solved first.
// ---------------------------------------------------------------------------
export function propagate(
  p: Puzzle,
  grid: Int8Array,
  s: Scratch,
  work: { n: number },
  seedRow = -1,
  seedCol = -1,
): string {
  const W = p.width;
  const H = p.height;
  const { rowDirty, colDirty, rowBuf, rowOut, colBuf, colOut } = s;
  rowDirty.fill(0, 0, H);
  colDirty.fill(0, 0, W);
  if (seedRow >= 0 || seedCol >= 0) {
    if (seedRow >= 0) rowDirty[seedRow] = 1;
    if (seedCol >= 0) colDirty[seedCol] = 1;
  } else {
    rowDirty.fill(1, 0, H);
    colDirty.fill(1, 0, W);
  }
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      work.n++;
      // Buffers are sized to the longest line: pass length-exact views, or
      // solveLine would solve a line padded with phantom unknown cells.
      if (!solveLine(rowBuf.subarray(0, W), p.rows[y]!, rowOut.subarray(0, W), s)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      work.n++;
      if (!solveLine(colBuf.subarray(0, H), p.cols[x]!, colOut.subarray(0, H), s)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  // No unknown cell left: a line that filled up was skipped above, so verify
  // every line against its clue before calling the grid solved.
  return verify(p, grid) ? 'solved' : 'contradiction';
}

// Whether a grid with no unknown cell satisfies every clue.
export function verify(p: Puzzle, grid: Int8Array): boolean {
  const W = p.width;
  const H = p.height;
  const clueOf = (cells: Int8Array | number[]): number[] => {
    const out: number[] = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(clueOf(grid.subarray(y * W, (y + 1) * W)), p.rows[y]!)) return false;
  }
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!same(clueOf(col), p.cols[x]!)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Probing: try each unknown cell both ways (with propagation); a value that
// contradicts is ruled out, cells both trials agree on are kept. Repeats
// until a full pass moves nothing. Bounded by work budget (line solves).
// Returns 'solved' | 'stuck' | 'contradiction'.
// ---------------------------------------------------------------------------
export function probe(p: Puzzle, grid: Int8Array, s: Scratch, work: { n: number }, maxWork: number): string {
  const W = p.width;
  const H = p.height;
  let r = propagate(p, grid, s, work);
  if (r !== 'stuck' || work.n > maxWork) return r;
  const trial = new Int8Array(grid.length);
  for (let moved = true; moved; ) {
    moved = false;
    let settled = 0;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.n > maxWork) return 'stuck';
      const y = (cell / W) | 0;
      const x = cell % W;
      // Trial FILLED.
      trial.set(grid);
      trial[cell] = FILLED;
      const wa = { n: 0 };
      const ra = propagate(p, trial, s, wa, y, x);
      work.n += wa.n;
      if (ra === 'solved') {
        grid.set(trial);
        return 'solved';
      }
      // Trial EMPTY.
      const trialB = new Int8Array(grid.length);
      trialB.set(grid);
      trialB[cell] = EMPTY;
      const wb = { n: 0 };
      const rb = propagate(p, trialB, s, wb, y, x);
      work.n += wb.n;
      if (rb === 'solved' && ra === 'contradiction') {
        grid.set(trialB);
        return 'solved';
      }
      if (ra === 'contradiction' && rb === 'contradiction') return 'contradiction';
      let changed = false;
      if (ra === 'contradiction') {
        grid.set(trialB);
        changed = true;
      } else if (rb === 'contradiction') {
        grid.set(trial);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && trial[i] !== UNKNOWN && trial[i] === trialB[i]) {
            grid[i] = trial[i];
            changed = true;
          }
        }
        if (changed) {
          const rr = propagate(p, grid, s, work);
          if (rr !== 'stuck') return rr;
        }
      }
      if (changed) {
        moved = true;
        settled++;
      }
      if (work.n > maxWork) return 'stuck';
    }
    // A pass that settles almost nothing is burning work: probing has nothing
    // to bite on here (the big random puzzles), so stop.
    if (settled < 5 && work.n > 5000) return 'stuck';
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
export interface Rng {
  (): number; // uniform in [0, 1)
}

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLACEMENT_CAP = 24;

export interface SearchState {
  nodes: number;
  maxNodes: number;
  exhausted: boolean;
  work: { n: number };
}

interface Branch {
  line: 'row' | 'col';
  index: number;
  placements: Int8Array[] | null;
  cell: number;
}

function chooseBranch(p: Puzzle, grid: Int8Array, s: Scratch, rand: Rng | null): Branch | null {
  const W = p.width;
  const H = p.height;
  const line = new Int8Array(Math.max(W, H));
  // The most constrained line: fewest unknown cells. Only it is weighed for
  // placement branching; counting every line each node is wasted work.
  let bestLine: 'row' | 'col' = 'row';
  let bestIndex = -1;
  let bestUnknown = Infinity;
  let bestCell = -1;
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        unknown++;
        if (first < 0) first = y * W + x;
      }
    }
    if (unknown > 0 && unknown < bestUnknown) {
      bestUnknown = unknown;
      bestLine = 'row';
      bestIndex = y;
      bestCell = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        unknown++;
        if (first < 0) first = y * W + x;
      }
    }
    if (unknown > 0 && unknown < bestUnknown) {
      bestUnknown = unknown;
      bestLine = 'col';
      bestIndex = x;
      bestCell = first;
    }
  }
  if (bestIndex < 0) return null;
  let placements: Int8Array[] | null = null;
  if (bestUnknown <= PLACEMENT_CAP) {
    if (bestLine === 'row') {
      for (let x = 0; x < W; x++) line[x] = grid[bestIndex * W + x];
    } else {
      for (let y = 0; y < H; y++) line[y] = grid[y * W + bestIndex];
    }
    const clue = bestLine === 'row' ? p.rows[bestIndex]! : p.cols[bestIndex]!;
    const len = bestLine === 'row' ? W : H;
    if (countPlacements(line.subarray(0, len), clue, PLACEMENT_CAP, s) <= PLACEMENT_CAP) {
      placements = [];
      enumPlacements(line.subarray(0, len), clue, placements);
    }
  }
  if (rand !== null && placements === null) {
    // Random unknown cell instead, seeded: restarts explore different regions.
    let total = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) total++;
    let pick = Math.floor(rand() * total);
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN && pick-- === 0) {
        bestCell = i;
        break;
      }
    }
  }
  return { line: bestLine, index: bestIndex, placements, cell: bestCell };
}

export function dfs(p: Puzzle, grid: Int8Array, s: Scratch, st: SearchState, rand: Rng | null): Int8Array | null {
  if (st.exhausted) return null;
  st.nodes++;
  if (st.nodes > st.maxNodes) {
    st.exhausted = true;
    return null;
  }
  const status = propagate(p, grid, s, st.work);
  if (status === 'contradiction') return null;
  if (status === 'solved') return grid;
  const branch = chooseBranch(p, grid, s, rand);
  if (branch === null) return null;
  const W = p.width;
  if (branch.placements !== null && branch.placements.length > 0) {
    const pls = branch.placements;
    const order = pls.map((_, i) => i);
    if (rand !== null) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const t = order[i]!;
        order[i] = order[j]!;
        order[j] = t;
      }
    }
    for (const oi of order) {
      const pl = pls[oi]!;
      const g = grid.slice();
      if (branch.line === 'row') {
        for (let x = 0; x < W; x++) g[branch.index * W + x] = pl[x]!;
      } else {
        for (let y = 0; y < p.height; y++) g[y * W + branch.index] = pl[y]!;
      }
      const r = dfs(p, g, s, st, rand);
      if (r !== null) return r;
      if (st.exhausted) return null;
    }
    return null;
  }
  const order: number[] = rand !== null && rand() < 0.5 ? [EMPTY, FILLED] : [FILLED, EMPTY];
  for (const v of order) {
    const g = grid.slice();
    g[branch.cell] = v;
    const r = dfs(p, g, s, st, rand);
    if (r !== null) return r;
    if (st.exhausted) return null;
  }
  return null;
}

export function gridText(p: Puzzle, grid: Int8Array): string {
  const rows: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += grid[y * p.width + x] === FILLED ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

export function maxBlocks(p: Puzzle): number {
  let m = 0;
  for (const c of [...p.rows, ...p.cols]) m = Math.max(m, c.length);
  return m;
}

// Solve one puzzle. Strategy: propagate, probe (bounded), deterministic DFS,
// then seeded randomized restarts with growing node budgets. All budgets are
// work counts, so the result is identical on every run.
export interface SolveStats {
  nodes: number;
  work: number;
  restarts: number;
  solved: boolean;
}

export function solvePuzzle(p: Puzzle, nodeBudget: number, probeWork: number, stats?: SolveStats): Int8Array {
  const s = makeScratch(Math.max(p.width, p.height), maxBlocks(p));
  const grid = new Int8Array(p.width * p.height);
  const work = { n: 0 };
  let totalNodes = 0;
  let restarts = 0;
  // Probe once at the root: it collapses the mid-size puzzles outright.
  const pr = probe(p, grid, s, work, probeWork);
  if (pr === 'solved') {
    if (stats) {
      stats.nodes = 0;
      stats.work = work.n;
      stats.restarts = 0;
      stats.solved = true;
    }
    return grid;
  }
  const base = grid.slice();
  // Deterministic DFS first, with half the budget; restarts share the rest.
  let remaining = nodeBudget;
  let st: SearchState = { nodes: 0, maxNodes: Math.max(100, Math.floor(nodeBudget / 2)), exhausted: false, work };
  let solved = dfs(p, base.slice(), s, st, null);
  totalNodes += st.nodes;
  remaining -= st.nodes;
  if (solved !== null) {
    if (stats) {
      stats.nodes = totalNodes;
      stats.work = work.n;
      stats.restarts = 0;
      stats.solved = true;
    }
    return solved;
  }
  if (!st.exhausted) {
    // Search space exhausted without a solution: cannot happen (a solution
    // exists), but stay total and answer the partial grid.
    if (stats) {
      stats.nodes = totalNodes;
      stats.work = work.n;
      stats.restarts = 0;
      stats.solved = false;
    }
    propagate(p, grid, s, work);
    return grid;
  }
  // Randomized restarts with growing budgets, inside what is left.
  let budget = Math.max(50, Math.floor(remaining / 6));
  for (let r = 0; r < 6 && remaining > 0; r++) {
    restarts++;
    const rand = mulberry32(0x9e3779b9 + r * 7919 + p.width * 131 + p.height * 17);
    st = { nodes: 0, maxNodes: Math.min(budget, remaining), exhausted: false, work };
    solved = dfs(p, base.slice(), s, st, rand);
    totalNodes += st.nodes;
    remaining -= st.nodes;
    if (solved !== null) {
      if (stats) {
        stats.nodes = totalNodes;
        stats.work = work.n;
        stats.restarts = restarts;
        stats.solved = true;
      }
      return solved;
    }
    if (!st.exhausted) break; // exhausted the tree: no solution in it (should not happen)
    budget *= 2;
  }
  if (stats) {
    stats.nodes = totalNodes;
    stats.work = work.n;
    stats.restarts = restarts;
    stats.solved = false;
  }
  propagate(p, grid, s, work);
  return grid;
}
