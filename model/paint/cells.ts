/** The pigment-cell automaton (colour/pigment.ts rules) re-run natively on
 * the body surface.
 *
 * The sheet is a "reduced grid": columns of equal world length along the
 * flank, each with as many cells around as its girth holds (girth / cell), so a
 * cell is about one cell-size square everywhere — on the deep flank, the narrow
 * peduncle and the snout alike. Rows wrap, so marks run seamlessly over the
 * back and belly. The kernel, the growth stretch and the 12 % nucleation flip
 * are those of `pigmentCells`; only the neighbourhood is surface-aware. */
import type { CellRule } from '../../colour/pigment.ts';
import type { Random } from '../../colour/random.ts';
import { columnAt, sAtLength, type SurfaceGrid } from './grid.ts';

export interface CellSheet {
  length: number;
  cols: number;
  /** Cells around each column, and each column's first cell index. */
  R: Int32Array;
  offset: Int32Array;
  /** Blurred density, 0..1. */
  values: Float32Array;
  /** World size of a cell. */
  cell: number;
}

interface Layout { cols: number; R: Int32Array; offset: Int32Array; total: number }

function layout(grid: SurfaceGrid, cols: number, cell: number): Layout {
  const length = grid.A[grid.NU - 1];
  const R = new Int32Array(cols), offset = new Int32Array(cols + 1);
  for (let i = 0; i < cols; i++) {
    const s = sAtLength(grid, (i + 0.5) / cols * length);
    R[i] = Math.max(6, Math.round(columnAt(grid, grid.girth, s) / cell));
    offset[i + 1] = offset[i] + R[i];
  }
  return { cols, R, offset, total: offset[cols] };
}

const wrap = (i: number, n: number) => ((i % n) + n) % n;

/** Positive and negative neighbour lists for the automaton kernel. */
function neighbours(l: Layout, rule: CellRule) {
  const inner = 2.4, outer = 5.6;
  // The kernel only depends on (dx, dy): +1 inside `inner`, −w out to `outer`.
  const kind = new Int8Array(19 * 19);
  for (let dx = -9; dx <= 9; dx++) for (let dy = -9; dy <= 9; dy++) {
    const a = dx * rule.sx, b = dy * rule.sy, d = Math.sqrt(a * a + b * b);
    kind[(dx + 9) * 19 + dy + 9] = d < inner ? 1 : d < outer ? -1 : 0;
  }
  const posStart = new Int32Array(l.total + 1), negStart = new Int32Array(l.total + 1);
  let pos: Int32Array = new Int32Array(l.total * 24), neg: Int32Array = new Int32Array(l.total * 80);
  let np = 0, nn = 0;
  const grow = (a: Int32Array, need: number) => { if (need <= a.length) return a; const b = new Int32Array(Math.max(need, a.length * 2)); b.set(a); return b; };
  let k = 0;
  for (let i = 0; i < l.cols; i++) {
    const Ri = l.R[i];
    for (let j = 0; j < Ri; j++, k++) {
      posStart[k] = np; negStart[k] = nn;
      pos = grow(pos, np + 361); neg = grow(neg, nn + 361);
      const v = (j + 0.5) / Ri;
      for (let dx = -9; dx <= 9; dx++) {
        const c = i + dx;
        if (c < 0 || c >= l.cols) continue;
        const Rc = l.R[c], o = l.offset[c];
        const base = Math.round(v * Rc - 0.5);
        const lo = Math.max(-9, -Math.floor((Rc - 1) / 2)), hi = Math.min(9, Math.floor(Rc / 2));
        const row = (dx + 9) * 19 + 9;
        for (let dy = lo; dy <= hi; dy++) {
          const kk = kind[row + dy];
          if (!kk) continue;
          const idx = o + wrap(base + dy, Rc);
          if (kk > 0) pos[np++] = idx; else neg[nn++] = idx;
        }
      }
    }
  }
  posStart[l.total] = np; negStart[l.total] = nn;
  return { pos, neg, posStart, negStart };
}

function iterate(cells: Uint8Array, nb: ReturnType<typeof neighbours>, w: number, count: number): Uint8Array {
  const n = cells.length;
  for (let it = 0; it < count; it++) {
    const next = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      let p = 0, q = 0;
      for (let a = nb.posStart[k], e = nb.posStart[k + 1]; a < e; a++) p += cells[nb.pos[a]];
      for (let a = nb.negStart[k], e = nb.negStart[k + 1]; a < e; a++) q += cells[nb.neg[a]];
      const sum = p - w * q;
      next[k] = sum > 0 ? 1 : sum < 0 ? 0 : cells[k];
    }
    cells = next;
  }
  return cells;
}

/** Grow the pattern on the body. `cell` is the world size of one cell; it grows
 * when the sheet would exceed `limit` cells (as the 2D effect caps its grid). */
export function bodyPigmentCells(grid: SurfaceGrid, rule: CellRule, cell: number, random: Random, limit = 9000): CellSheet {
  const length = Math.max(1e-3, grid.A[grid.NU - 1]);
  let cols = Math.max(12, Math.round(length / cell));
  let l = layout(grid, cols, cell);
  if (l.total > limit) {
    cell *= Math.sqrt(l.total / limit);
    cols = Math.max(12, Math.round(length / cell));
    l = layout(grid, cols, cell);
  }
  // Young fish: the same girth on a shorter body (wider cells along it).
  const cols1 = Math.max(10, Math.round(cols * 0.6));
  const l1 = layout(grid, cols1, cell);
  let cells1: Uint8Array = new Uint8Array(l1.total);
  for (let k = 0; k < l1.total; k++) cells1[k] = Number(random.next() < rule.density);
  cells1 = iterate(cells1, neighbours(l1, rule), rule.w, 4);
  let cells: Uint8Array = new Uint8Array(l.total);
  for (let i = 0, k = 0; i < cols; i++) {
    const i1 = Math.min(cols1 - 1, Math.floor(i / cols * cols1));
    for (let j = 0; j < l.R[i]; j++, k++) {
      const j1 = Math.min(l1.R[i1] - 1, Math.floor((j + 0.5) / l.R[i] * l1.R[i1]));
      const v = cells1[l1.offset[i1] + j1];
      // Stretching thins every mark; flipping a few cells lets new ones nucleate.
      cells[k] = random.next() < 0.12 ? 1 - v : v;
    }
  }
  cells = iterate(cells, neighbours(l, rule), rule.w, 5);
  // 3×3 blur on the surface neighbourhood.
  const values = new Float32Array(l.total);
  for (let i = 0, k = 0; i < cols; i++) {
    for (let j = 0; j < l.R[i]; j++, k++) {
      const v = (j + 0.5) / l.R[i];
      let sum = 0, n = 0;
      for (let dx = -1; dx <= 1; dx++) {
        const c = i + dx;
        if (c < 0 || c >= cols) continue;
        const Rc = l.R[c], base = Math.round(v * Rc - 0.5);
        for (let dy = -1; dy <= 1; dy++) { sum += cells[l.offset[c] + wrap(base + dy, Rc)]; n++; }
      }
      values[k] = sum / n;
    }
  }
  return { length, cols, R: l.R, offset: l.offset, values, cell };
}

function sampleColumn(sheet: CellSheet, c: number, v: number): number {
  const R = sheet.R[c], o = sheet.offset[c];
  const f = v * R - 0.5;
  const j = Math.floor(f), t = f - j;
  return sheet.values[o + wrap(j, R)] * (1 - t) + sheet.values[o + wrap(j + 1, R)] * t;
}

/** Density at flank length `a` and v (= θ/2π), bilinear, wrapping in v. */
export function sampleSheet(sheet: CellSheet, a: number, v: number): number {
  const f = Math.max(0, Math.min(sheet.cols - 1, a / sheet.length * sheet.cols - 0.5));
  const i = Math.min(sheet.cols - 2, Math.floor(f)), t = f - i;
  if (sheet.cols < 2) return sampleColumn(sheet, 0, v);
  return sampleColumn(sheet, i, v) * (1 - t) + sampleColumn(sheet, i + 1, v) * t;
}
