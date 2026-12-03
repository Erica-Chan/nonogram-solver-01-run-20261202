// Nonogram solver entrypoint: reads every puzzle.txt under /input/<id>/
// (or $MAKEFUN_INPUT_DIR) and writes /output/<id>/solution.txt
// (or $MAKEFUN_OUTPUT_DIR). The solving itself is in solver.ts.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gridText, parsePuzzle, solvePuzzle } from './solver.ts';

// Node budget per puzzle, scaled by area: large puzzles get more search.
// Node budget per puzzle, scaled by area. The big puzzles are propagation-flat:
// a large search there burns the whole wall without solving, so their budget
// is capped small and the set stays well inside the 60 s wall (the small and
// mid puzzles solve in ~1.5 s; the four big ones get a bounded attempt each).
// Node budget per puzzle, scaled by area. When probing collapses a puzzle
// the search finishes in a handful of nodes; when it does not, thousands of
// nodes do not solve it either (the big puzzles are propagation-flat), so
// the budgets stay small and the whole set fits well inside the 60 s wall.
function nodeBudget(p: { width: number; height: number }): number {
  const area = p.width * p.height;
  if (area <= 900) return 4000;
  if (area <= 2500) return 500;
  return 300;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const area = puzzle.width * puzzle.height;
  const grid = solvePuzzle(puzzle, nodeBudget(puzzle), area <= 2500 ? 120000 : 20000);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
