// Rubik's Cube solver V6 — the rescue retune of V4. V4 graded 774,055 on
// practice but was REJECTED by the server grader for timing out: its
// grade-local run takes ~39 s on this machine, and the grader's pinned
// sandbox (1 CPU, 512 MB, 60 s wall) evidently runs slower, so the same
// entry fails there. V6 keeps V4's solver exactly and retunes only the
// node budgets, so the slowest grade-local execution lands at ~21 s —
// about a third of the 60 s wall — with the best practice score that
// budget buys. Measured on this VM (Node v24, 1.5 shared CPUs): the
// depth-13 ladder is steep — a 100M-per-axis cap with a 580M shared budget
// (V4) wins four cubes; at an 80M cap the same three wins land
// (i004 20→15, i006 20→19, i007 20→16 — i007's win sits between 75M and
// 80M nodes of enumeration, a 75M cap loses it) and a 240M shared budget
// funds exactly those three jobs, for 768,523 on practice at ~21 s
// grade-local. A 50M cap keeps only two wins (746,473); dropping depth-13
// entirely falls back to the exact two-phase base (711,750, ~11 s). The
// deep-12 limit drops from 40M to 20M: no measured deep-12 job ever spent
// more than 12M nodes on practice or on fresh sets A/B/C, so the cut
// changes no score anywhere measured and only guards the tail on an unseen
// draw. Per-view stays 4M: a 3M cap measurably loses base lengths on fresh
// set A, so it is not worth the ~1 s it saves.
// Reads each /input/<id>/cube.txt (54-letter facelet string, Kociemba order
// U,R,F,D,L,B) and writes /output/<id>/solution.txt (space-separated
// half-turn-metric moves). Deterministic: every search is budgeted in nodes,
// never wall-clock time, and uses no randomness. Node 22, stdlib only, one file.
//
// Method (Kociemba, implemented from scratch): cubie-level cube, coordinates
// (twist, flip, slice, corner/edge permutation, parity) with move tables and
// pruning tables generated at runtime by BFS. Phase-1 pruning uses three
// admissible bounds — (flip,slice), (twist,slice) and the (flip,twist) plane —
// the third roughly halves the enumeration cost. Phase 2 is an exact IDA*
// over the subgroup <U,D,R2,F2,L2,B2>. The base pass is the exact two-phase
// optimum for phase-1 depth ≤ 12 over three axes; a deep depth-12-only pass
// then hunts long-phase-1 / tiny-phase-2 decompositions on poor cubes; finally
// a depth-13 pass spends a shared node budget on the worst cubes (axes in
// FB, UD, RL order), which is where the 13+2 / 13+3 optimal decompositions live.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// ------------------------------------------------------------------ constants
const FACES = 'URFDLB';
// The six quarter turns, as cubie permutation + orientation deltas.
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BCP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const BCO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const BEP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BEO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
// Facelet indices of each corner (3) and edge (2) slot, Kociemba order.
const CF = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EF = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
// Move number: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const mName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase-2 (subgroup <U,D,R2,F2,L2,B2>) moves: U U2 U' R2 F2 D D2 D' L2 B2.
const M2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const ISH = new Uint8Array(18), HIX = new Int8Array(18).fill(-1);
for (let h = 0; h < 10; h++) { ISH[M2[h]] = 1; HIX[M2[h]] = h; }

// ------------------------------------------------------------------ combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = [];
  for (let k = 0; k <= 12; k++) CNK[n][k] = (k < 0 || k > n) ? 0 : (k === 0 || k === n) ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
function cIdx(pos, k) { // index of sorted k-subset pos of {0..n-1}
  let v = 0;
  for (let i = 0; i < k; i++) v += CNK[pos[i]][i + 1];
  return v;
}
function cUnk(v, n, k, pos) { // k-subset with index v (writes into pos)
  let x = k;
  for (let i = n - 1; i >= 0; i--) {
    const c = CNK[i][x];
    if (v >= c) { pos[--x] = i; v -= c; if (x === 0) break; }
  }
  return pos;
}
function pIdx(a, k) { // Lehmer code of permutation a of 0..k-1
  let v = 0;
  for (let i = 0; i < k; i++) {
    let s = 0;
    for (let j = i + 1; j < k; j++) if (a[j] < a[i]) s++;
    v += s * FACT[k - 1 - i];
  }
  return v;
}
function pUnk(v, k, a) { // permutation with Lehmer code v (writes into a)
  const av = [];
  for (let i = 0; i < k; i++) av.push(i);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i], q = (v / f) | 0;
    v -= q * f; a[i] = av[q]; av.splice(q, 1);
  }
  return a;
}

// ------------------------------------------------------------------ cubie model
// A cube is a flat Int8Array(40): cp[8], co[8], ep[12], eo[12]. cp[i] is the
// corner piece in slot i, co[i] its twist; ep/eo likewise for edges.
function solved() {
  const c = new Int8Array(40);
  for (let i = 0; i < 8; i++) c[i] = i;
  for (let i = 0; i < 12; i++) c[16 + i] = i;
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c[i] !== i || c[8 + i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c[16 + i] !== i || c[28 + i] !== 0) return false;
  return true;
}
// Apply one quarter turn of face f in place.
function turn1(c, f) {
  const p = BCP[f], o = BCO[f], q = BEP[f], r = BEO[f];
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c[p[i]]; co[i] = (c[8 + p[i]] + o[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c[16 + q[i]]; eo[i] = (c[28 + q[i]] + r[i]) % 2; }
  c.set(cp, 0); c.set(co, 8); c.set(ep, 16); c.set(eo, 28);
  return c;
}
// Apply move m (face*3+power) in place.
function turn(c, m) {
  const f = (m / 3) | 0;
  for (let k = 0; k <= m % 3; k++) turn1(c, f);
  return c;
}
function parity(c) { // parity (0 even, 1 odd) of the corner permutation
  let s = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (c[i] > c[j]) s++;
  return s % 2;
}
// The cube a 54-letter facelet string names, or null when it names none.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solved(), seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CF[i][(ori + 1) % 3]], b = s[CF[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CC[k][0] === s[CF[i][ori]] && CC[k][1] === a && CC[k][2] === b) { j = k; break; }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c[i] = j; c[8 + i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EC[k][0] === a && EC[k][1] === b) { j = k; break; }
    if (j < 0) for (let k = 0; k < 12; k++) if (EC[k][0] === b && EC[k][1] === a) { j = k; o = 1; break; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c[16 + i] = j; c[28 + i] = o;
  }
  return c;
}
// The 54-letter facelet string of a cube.
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + c[8 + i]) % 3]] = CC[c[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + c[28 + i]) % 2]] = EC[c[16 + i]][n];
  return out.join('');
}

// ------------------------------------------------------------------ coordinates
// twist 0..2186 (co[0..6] base 3), flip 0..2047 (eo[0..10] base 2),
// FRtoBR 0..11879 (slice-edge combination 495 x permutation 24),
// sliceComb 0..494, URFtoDLF 0..20159 (corners 0..5: comb 28 x perm 720),
// URtoUL / UBtoDF 0..1319 (edges 0..2 / 3..5: comb 220 x perm 6),
// edgePerm 0..20159 (in the subgroup: edges 0..5 among the 8 non-slice slots).
const N_TW = 2187, N_FL = 2048, N_FR = 11880, N_SL = 495;
const N_UD = 20160, N_UL = 1320, N_UF = 1320, N_EP = 20160, N_SP = 24;
const SL_HOME = 494; // slice combination of the solved cube (slice edges in slots 8..11)
const FR_HOME = SL_HOME * 24; // FRtoBR of the solved cube's combination
function gFlip(c) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + c[28 + i]; return v; }
function sFlip(c, v) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { c[28 + i] = v % 2; s += c[28 + i]; v = (v / 2) | 0; }
  c[28 + 11] = (2 - (s % 2)) % 2;
}
function gTwist(c) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + c[8 + i]; return v; }
function sTwist(c, v) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { c[8 + i] = v % 3; s += c[8 + i]; v = (v / 3) | 0; }
  c[8 + 7] = (3 - (s % 3)) % 3;
}
function slicePos(c) { // [positions of slice edges, slice edges in that order]
  const pos = [], ord = [];
  for (let i = 0; i < 12; i++) if (c[16 + i] >= 8) { pos.push(i); ord.push(c[16 + i] - 8); }
  return [pos, ord];
}
function gFR(c) { const [p, o] = slicePos(c); return cIdx(p, 4) * 24 + pIdx(o, 4); }
function sFR(c, v) {
  const comb = (v / 24) | 0, perm = v % 24;
  const pos = cUnk(comb, 12, 4, [0, 0, 0, 0]), ord = pUnk(perm, 4, [0, 0, 0, 0]);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let r = 0;
  for (let i = 0; i < 12; i++) { const k = pos.indexOf(i); c[16 + i] = k >= 0 ? 8 + ord[k] : rest[r++]; }
}
const gSlice = (c) => (gFR(c) / 24) | 0;
const sSlice = (c, v) => sFR(c, v * 24);
function gUD(c) {
  const pos = [], ord = [];
  for (let i = 0; i < 8; i++) if (c[i] <= 5) { pos.push(i); ord.push(c[i]); }
  return cIdx(pos, 6) * 720 + pIdx(ord, 6);
}
function sUD(c, v) {
  const comb = (v / 720) | 0, perm = v % 720;
  const pos = cUnk(comb, 8, 6, [0, 0, 0, 0, 0, 0]), ord = pUnk(perm, 6, [0, 0, 0, 0, 0, 0]);
  const rest = [6, 7];
  let r = 0;
  for (let i = 0; i < 8; i++) { const k = pos.indexOf(i); c[i] = k >= 0 ? ord[k] : rest[r++]; }
}
function gUL(c) {
  const pos = [], ord = [];
  for (let i = 0; i < 12; i++) if (c[16 + i] <= 2) { pos.push(i); ord.push(c[16 + i]); }
  return cIdx(pos, 3) * 6 + pIdx(ord, 3);
}
function sUL(c, v) {
  const comb = (v / 6) | 0, perm = v % 6;
  const pos = cUnk(comb, 12, 3, [0, 0, 0]), ord = pUnk(perm, 3, [0, 0, 0]);
  const rest = [3, 4, 5, 6, 7, 8, 9, 10, 11];
  let r = 0;
  for (let i = 0; i < 12; i++) { const k = pos.indexOf(i); c[16 + i] = k >= 0 ? ord[k] : rest[r++]; }
}
function gUF(c) {
  const pos = [], ord = [];
  for (let i = 0; i < 12; i++) { const e = c[16 + i]; if (e >= 3 && e <= 5) { pos.push(i); ord.push(e - 3); } }
  return cIdx(pos, 3) * 6 + pIdx(ord, 3);
}
function sUF(c, v) {
  const comb = (v / 6) | 0, perm = v % 6;
  const pos = cUnk(comb, 12, 3, [0, 0, 0]), ord = pUnk(perm, 3, [0, 0, 0]);
  const rest = [0, 1, 2, 6, 7, 8, 9, 10, 11];
  let r = 0;
  for (let i = 0; i < 12; i++) { const k = pos.indexOf(i); c[16 + i] = k >= 0 ? 3 + ord[k] : rest[r++]; }
}
function gEP(c) { // edge permutation inside the subgroup
  const pos = [], ord = [];
  for (let i = 0; i < 8; i++) if (c[16 + i] <= 5) { pos.push(i); ord.push(c[16 + i]); }
  return cIdx(pos, 6) * 720 + pIdx(ord, 6);
}
function sEP(c, v) {
  const comb = (v / 720) | 0, perm = v % 720;
  const pos = cUnk(comb, 8, 6, [0, 0, 0, 0, 0, 0]), ord = pUnk(perm, 6, [0, 0, 0, 0, 0, 0]);
  const rest = [6, 7];
  let r = 0;
  for (let i = 0; i < 8; i++) { const k = pos.indexOf(i); c[16 + i] = k >= 0 ? ord[k] : rest[r++]; }
  for (let i = 8; i < 12; i++) c[16 + i] = i;
}

// ------------------------------------------------------------------ move tables
// table[v*18 + m]: the coordinate after move m. Built by setting a cube to v,
// turning each face 4 times and reading the coordinate after turns 1, 2, 3.
function buildMT(size, setFn, getFn) {
  const t = new Int32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const c = solved();
    setFn(c, v);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) { turn1(c, f); t[v * 18 + f * 3 + p] = getFn(c); }
      turn1(c, f);
    }
  }
  return t;
}
function buildEPT() { // edge-perm table over the 10 subgroup moves only
  const t = new Int32Array(N_EP * 10);
  for (let v = 0; v < N_EP; v++) for (let h = 0; h < 10; h++) {
    const c = solved();
    sEP(c, v); turn(c, M2[h]); t[v * 10 + h] = gEP(c);
  }
  return t;
}
const T = {};
function initMT() {
  if (T.ok) return;
  T.fl = buildMT(N_FL, sFlip, gFlip);
  T.tw = buildMT(N_TW, sTwist, gTwist);
  T.fr = buildMT(N_FR, sFR, gFR);
  T.sl = buildMT(N_SL, sSlice, gSlice);
  T.ud = buildMT(N_UD, sUD, gUD);
  T.ul = buildMT(N_UL, sUL, gUL);
  T.uf = buildMT(N_UF, sUF, gUF);
  T.ep = buildEPT();
  T.ok = true;
}

// ------------------------------------------------------------------ pruning tables
// Phase 1: distance to the subgroup in the (flip, slice), (twist, slice) and
// (flip, twist) planes. Phase 2: distance to solved in the (cornerPerm,
// slicePerm, parity) and (edgePerm, slicePerm, parity) spaces, over the 10
// subgroup moves. Every entry is an exact distance in its coordinate plane,
// hence a lower bound on the true distance — admissible for IDA*. The
// (flip,twist) plane is the V3 addition: it roughly halves the phase-1
// enumeration cost (measured: depth-13 nodes 353M -> 148M on i007 FB).
function bfs(size, moves, next, start = 0) {
  const t = new Uint8Array(size).fill(255);
  t[start] = 0;
  const q = new Int32Array(size);
  let h = 0, tl = 1;
  q[0] = start;
  let done = 1;
  while (h < tl) {
    const s = q[h++], d = t[s] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(s, moves[k]);
      if (t[j] === 255) { t[j] = d; q[tl++] = j; if (++done === size) return t; }
    }
  }
  return t;
}
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
function initPT() {
  if (T.pok) return;
  T.pFl = bfs(N_FL * N_SL, ALL, (s, m) => {
    const fl = (s / N_SL) | 0, sl = s % N_SL;
    return T.fl[fl * 18 + m] * N_SL + T.sl[sl * 18 + m];
  }, SL_HOME);
  T.pTw = bfs(N_TW * N_SL, ALL, (s, m) => {
    const tw = (s / N_SL) | 0, sl = s % N_SL;
    return T.tw[tw * 18 + m] * N_SL + T.sl[sl * 18 + m];
  }, SL_HOME);
  T.pFT = bfs(N_FL * N_TW, ALL, (s, m) => {
    const fl = (s / N_TW) | 0, tw = s % N_TW;
    return T.fl[fl * 18 + m] * N_TW + T.tw[tw * 18 + m];
  });
  const par = (p, m) => p ^ ((m % 3 === 1) ? 0 : 1);
  T.pC = bfs(N_UD * N_SP * 2, M2, (s, m) => {
    const pa = s % 2, r = (s / 2) | 0, sl = r % N_SP, pm = (r / N_SP) | 0;
    const np = T.ud[pm * 18 + m];
    const ns = T.fr[(FR_HOME + sl) * 18 + m] - FR_HOME;
    return (np * N_SP + ns) * 2 + par(pa, m);
  });
  T.pE = bfs(N_EP * N_SP * 2, M2, (s, m) => {
    const pa = s % 2, r = (s / 2) | 0, sl = r % N_SP, pm = (r / N_SP) | 0;
    const np = T.ep[pm * 10 + HIX[m]];
    const ns = T.fr[(FR_HOME + sl) * 18 + m] - FR_HOME;
    return (np * N_SP + ns) * 2 + par(pa, m);
  });
  T.pok = true;
}
function initTables() { initMT(); initPT(); }
// Lower bounds used by the search.
function d1(fl, tw, sl) {
  const a = T.pFl[fl * N_SL + sl], b = T.pTw[tw * N_SL + sl], c = T.pFT[fl * N_TW + tw];
  let m = a > b ? a : b;
  return c > m ? c : m;
}
function d2(co, ed, sl, pa) {
  const a = T.pC[(co * N_SP + sl) * 2 + pa], b = T.pE[(ed * N_SP + sl) * 2 + pa];
  return a > b ? a : b;
}
// Merge the two 3-edge coordinates into the subgroup edge permutation.
const _p3 = [0, 0, 0], _o3 = [0, 0, 0];
function dec3(coord, lo, at) {
  const comb = (coord / 6) | 0, perm = coord % 6;
  cUnk(comb, 12, 3, _p3); pUnk(perm, 3, _o3);
  for (let j = 0; j < 3; j++) at[_p3[j]] = lo + _o3[j];
}
function mergeEP(ul, uf) {
  const at = new Array(12).fill(-1);
  dec3(ul, 0, at); dec3(uf, 3, at);
  const pos = [], ord = [];
  for (let i = 0; i < 8; i++) if (at[i] >= 0 && at[i] <= 5) { pos.push(i); ord.push(at[i]); }
  return cIdx(pos, 6) * 720 + pIdx(ord, 6);
}

// ------------------------------------------------------------------ the search
// Allowed moves after a move of face `last` (6 = start): never the same face
// twice running, and opposite faces only in the canonical order U D, R L, F B
// (a pair of opposite faces commutes, so one order suffices).
const NX1 = [], NX2 = [];
for (let last = 0; last <= 6; last++) {
  const a = [], b = [];
  for (let f = 0; f < 6; f++) {
    if (last === 6 || (f !== last && f !== last - 3)) {
      for (let p = 0; p < 3; p++) a.push(f * 3 + p);
      for (let p = 0; p < 3; p++) if (ISH[f * 3 + p]) b.push(f * 3 + p);
    }
  }
  NX1.push(a); NX2.push(b);
}
// A solver run for one cube in one view. `nodes` counts search nodes; the run
// stops when it passes `limit`, so the work (and the output) is a function of
// the budget alone, never of the clock. `best`/`bestLen` hold the shortest
// solution so far. Candidates are the phase-1 solutions collected (d1, H-state
// coords, phase-2 lower bound, phase-1 path) for the exact pass.
// The phase-1 enumeration is capped at depth 12 (the coset diameter) in the
// base pass; the node budget, not the depth, is what limits the depth-12
// enumeration. Note: p1 stops at the phase-1 budget (70%), so a long depth-12
// enumeration leaves room for the phase-2 tries below.
const MAXD1 = 12;
function newCtx(cube, limit) {
  return {
    limit, p1Lim: Math.floor(limit * 0.7), p1stop: false,
    nodes: 0, stop: false, best: null, bestLen: 23,
    path: new Int8Array(64),
    fl0: gFlip(cube), tw0: gTwist(cube), fr0: gFR(cube),
    ud0: gUD(cube), ul0: gUL(cube), uf0: gUF(cube), pa0: parity(cube),
    cD1: [], cCo: [], cEd: [], cSl: [], cPa: [], cLB: [], cPath: [], cOff: [],
    firstDone: -1,
  };
}
const slOf = (fr) => (fr / 24) | 0;
// Phase 2: IDA* over the subgroup moves for exactly `togo` moves from
// (corner, edge, slice, parity). Fills path[depth..] on success.
function p2(S, depth, togo, co, ed, sl, pa, last) {
  if (++S.nodes > S.limit) { S.stop = true; return false; }
  if (togo === 0) return co === 0 && ed === 0 && sl === 0 && pa === 0;
  if (d2(co, ed, sl, pa) > togo) return false;
  const nx = NX2[last];
  for (let k = 0; k < nx.length; k++) {
    const m = nx[k];
    S.path[depth] = m;
    if (p2(S, depth + 1, togo - 1,
      T.ud[co * 18 + m], T.ep[ed * 10 + HIX[m]],
      T.fr[(FR_HOME + sl) * 18 + m] - FR_HOME, pa ^ ((m % 3 === 1) ? 0 : 1), (m / 3) | 0)) return true;
    if (S.stop) return false;
  }
  return false;
}
// Record an H-state reached at phase-1 depth d1 (path[0..d1)), with its
// phase-2 coordinates and lower bound. Only candidates that could beat the
// current best are kept.
function recH(S, d1, co, ed, sl, pa) {
  const lb = d2(co, ed, sl, pa);
  if (d1 + lb >= S.bestLen) return;
  S.cD1.push(d1); S.cCo.push(co); S.cEd.push(ed); S.cSl.push(sl); S.cPa.push(pa); S.cLB.push(lb);
  S.cOff.push(S.cPath.length);
  for (let i = 0; i < d1; i++) S.cPath.push(S.path[i]);
}
// Phase-2 coordinates of the H-state reached by path[0..d1), by replaying the
// path from the start. The phase-1 DFS does not track the corner/edge
// coordinates (three table lookups per node); they are only needed at the
// H-states, which are rare next to the nodes, so replaying is far cheaper.
function coordsAt(S, d1) {
  let co = S.ud0, ul = S.ul0, uf = S.uf0;
  for (let i = 0; i < d1; i++) {
    const m = S.path[i];
    co = T.ud[co * 18 + m]; ul = T.ul[ul * 18 + m]; uf = T.uf[uf * 18 + m];
  }
  return [co, mergeEP(ul, uf)];
}
// Phase 1: DFS to exactly `togo` moves from (flip, twist, frtoBR, parity).
// At depth 0 in the subgroup, the H-state is recorded. Only the phase-1
// coordinates are tracked during the search; the phase-2 coordinates are
// recovered by replay at the H-states (see coordsAt).
function p1(S, depth, togo, fl, tw, fr, pa, last) {
  if (++S.nodes > S.p1Lim) { S.p1stop = true; return; }
  if (togo === 0) {
    if (fl === 0 && tw === 0 && slOf(fr) === SL_HOME) {
      const ce = coordsAt(S, depth);
      recH(S, depth, ce[0], ce[1], fr - FR_HOME, pa);
    }
    return;
  }
  if (d1(fl, tw, slOf(fr)) > togo) return;
  const nx = NX1[last];
  for (let k = 0; k < nx.length; k++) {
    const m = nx[k];
    S.path[depth] = m;
    p1(S, depth + 1, togo - 1,
      T.fl[fl * 18 + m], T.tw[tw * 18 + m], T.fr[fr * 18 + m],
      pa ^ ((m % 3 === 1) ? 0 : 1), (m / 3) | 0);
    if (S.p1stop) return;
  }
}
// Try phase 2 for one candidate (index i into the candidate arrays), for
// every phase-2 length that could beat the best. Returns true on a new best.
function tryCand(S, i) {
  const d1v = S.cD1[i], co = S.cCo[i], ed = S.cEd[i], sl = S.cSl[i], pa = S.cPa[i];
  const base = S.cOff[i]; // paths are packed sequentially in cPath
  // Restore the phase-1 path for this candidate.
  for (let j = 0; j < d1v; j++) S.path[j] = S.cPath[base + j];
  const last = d1v === 0 ? 6 : (S.path[d1v - 1] / 3) | 0;
  for (let d2v = S.cLB[i]; d1v + d2v < S.bestLen; d2v++) {
    if (p2(S, d1v, d2v, co, ed, sl, pa, last)) {
      S.best = Array.from(S.path.subarray(0, d1v + d2v));
      S.bestLen = d1v + d2v;
      return true;
    }
    if (S.stop) return false;
  }
  return false;
}
// First solution, up to 22 moves: phase-1 depths in order, first phase-2 hit
// wins. Gives a quick upper bound so the exact pass is tightly budgeted.
// Candidates collected along the way are KEPT for the exact pass.
function findFirst(S) {
  if (S.fl0 === 0 && S.tw0 === 0 && slOf(S.fr0) === SL_HOME) {
    const co = S.ud0, ed = mergeEP(S.ul0, S.uf0), sl = S.fr0 - FR_HOME, pa = S.pa0;
    for (let d2v = d2(co, ed, sl, pa); d2v < 23; d2v++) {
      if (p2(S, 0, d2v, co, ed, sl, pa, 6)) { S.best = Array.from(S.path.subarray(0, d2v)); S.bestLen = d2v; return; }
      if (S.stop) return;
    }
    return;
  }
  for (let d1v = 0; d1v <= MAXD1 && S.best === null && !S.p1stop; d1v++) {
    const mark = S.cD1.length;
    p1(S, 0, d1v, S.fl0, S.tw0, S.fr0, S.pa0, 6);
    for (let i = mark; i < S.cD1.length && S.best === null && !S.stop; i++) tryCand(S, i);
    S.firstDone = d1v;
  }
}
// Try the candidates from index `from` in order of increasing (d1 + lower
// bound), tightening the best as solutions are found. Stops when the next
// candidate cannot beat the best, or the total node budget is spent.
function trySorted(S, from) {
  const n = S.cD1.length - from;
  const ord = new Array(n);
  for (let i = 0; i < n; i++) ord[i] = from + i;
  ord.sort((a, b) => (S.cD1[a] + S.cLB[a]) - (S.cD1[b] + S.cLB[b]) || S.cD1[a] - S.cD1[b]);
  for (let k = 0; k < n && !S.stop; k++) {
    const i = ord[k];
    if (S.cD1[i] + S.cLB[i] >= S.bestLen) break;
    tryCand(S, i);
  }
}
// The smallest (d1 + lower bound) among the collected candidates, and how
// many candidates attain it. A small minimum with many candidates means the
// view is rich in near-optimal decompositions — the best view to spend a
// deep depth-12 enumeration on.
function minLBInfo(S) {
  let mn = 99, cnt = 0;
  for (let i = 0; i < S.cD1.length; i++) {
    const t = S.cD1[i] + S.cLB[i];
    if (t < mn) { mn = t; cnt = 1; } else if (t === mn) cnt++;
  }
  return [mn, cnt];
}
// Exact pass, per depth: collect the phase-1 solutions at this depth, then
// run phase 2 on them in order of increasing (d1 + lower bound), tightening
// the best as solutions are found. Collecting per depth (rather than all
// depths up front) keeps the depth-12 enumeration affordable: the node budget
// stops it partway, and the best lower-bound candidates found so far are
// still tried. When a depth's candidates cannot beat the best, the best is
// the optimal two-phase length for this view (proven, unless the budget
// stopped the collection early).
function exactTP(S) {
  if (S.best === null) findFirst(S);
  if (S.stop) return;
  // Re-try findFirst's candidates in lower-bound order (it tried them in DFS
  // order and stopped at the first hit, which is usually long).
  trySorted(S, 0);
  if (S.stop) return;
  for (let d1v = S.firstDone + 1; d1v <= MAXD1 && !S.p1stop; d1v++) {
    const mark = S.cD1.length;
    p1(S, 0, d1v, S.fl0, S.tw0, S.fr0, S.pa0, 6);
    // Try this depth's candidates even if the enumeration hit its budget:
    // the partial set still holds the best lower-bound candidates so far.
    trySorted(S, mark);
  }
}
// Solve one cube (in this view) within `limit` nodes. Returns {moves, nodes,
// minLB, minCount}: the solution, the nodes spent, and the lower-bound info
// (see minLBInfo) for picking the view for a deep depth-12 pass.
function solveView(cube, limit) {
  if (isSolved(cube)) return { moves: [], nodes: 0, minLB: 0, minCount: 0 };
  const S = newCtx(cube, limit);
  exactTP(S);
  const [mn, cnt] = minLBInfo(S);
  return { moves: S.best, nodes: S.nodes, minLB: mn, minCount: cnt };
}
// Deep pass: enumerate phase-1 solutions at depth 12 only (the coset
// diameter), where the best decompositions often live — a long phase 1 with a
// tiny phase 2 (e.g. 12+4). Depth 12 is the most expensive enumeration, so it
// runs only on the single most promising view, for cubes whose base solution
// is poor. Returns {moves, nodes}.
function solveDeep12(cube, limit) {
  if (isSolved(cube)) return { moves: [], nodes: 0 };
  const S = newCtx(cube, limit);
  S.p1Lim = Math.floor(limit * 0.9); // reserve 10% for the phase-2 tries
  p1(S, 0, 12, S.fl0, S.tw0, S.fr0, S.pa0, 6);
  // Try the candidates even if the enumeration hit its budget: the partial
  // set still holds the best lower-bound candidates found so far.
  trySorted(S, 0);
  return { moves: S.best, nodes: S.nodes };
}
// Depth-13 pass (the V3 addition): enumerate phase-1 solutions at depth 13
// only. The optimal decompositions that two-phase at depth ≤ 12 cannot reach
// live here — a 13-move phase 1 to a favourable H-state with a tiny phase 2
// (13+2 = 15, 13+3 = 16). `bestLen` is the incumbent length: only candidates
// that could beat it are kept, and the enumeration runs under `limit` nodes
// (a partial enumeration still yields its best lower-bound candidates).
// Returns {moves, nodes}: the best solution found beating bestLen, or null.
function solveDeep13(cube, limit, bestLen) {
  if (isSolved(cube)) return { moves: [], nodes: 0 };
  const S = newCtx(cube, limit);
  S.bestLen = bestLen;
  S.p1Lim = Math.floor(limit * 0.95); // enumeration dominates; phase 2 is cheap
  p1(S, 0, 13, S.fl0, S.tw0, S.fr0, S.pa0, 6);
  trySorted(S, 0);
  return { moves: S.best, nodes: S.nodes };
}

// ------------------------------------------------------------------ views
// Three two-phase axes (UD, FB, RL). A rotation permutes facelet positions;
// relabelling the colours by the same face permutation puts the centres back
// home so fromFacelets accepts the rotated string. Solving the rotated cube
// and mapping the moves back through the inverse face permutation solves the
// original. (A 90-degree rotation about an axis leaves the best two-phase
// length unchanged — measured — so the extra views are not worth the budget;
// the budget goes to the depth-12 and depth-13 enumerations instead.)
function fPos(face, row, col) {
  switch (face) {
    case 0: return [col - 1, 1, row - 1];
    case 1: return [1, 1 - row, 1 - col];
    case 2: return [col - 1, 1 - row, 1];
    case 3: return [col - 1, -1, 1 - row];
    case 4: return [-1, 1 - row, col - 1];
    case 5: return [1 - col, 1 - row, -1];
  }
}
const NORMS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FKEY = new Map();
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  const p = fPos(f, r, c), n = NORMS[f];
  FKEY.set(p.join(',') + '|' + n.join(','), f * 9 + r * 3 + c);
}
function fMapOf(R) {
  const m = [];
  for (let f = 0; f < 6; f++) {
    const n2 = R(NORMS[f]);
    m[f] = NORMS.findIndex(n => n[0] === n2[0] && n[1] === n2[1] && n[2] === n2[2]);
  }
  return m;
}
function rotFacelets(s, R, fm) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const i = f * 9 + r * 3 + c;
    const p = fPos(f, r, c), n = NORMS[f];
    const j = FKEY.get(R(p).join(',') + '|' + R(n).join(','));
    out[j] = FACES[fm[FACES.indexOf(s[i])]];
  }
  return out.join('');
}
const VIEWS = [
  { R: (p) => p.slice() }, // UD axis
  { R: (p) => [p[0], p[2], -p[1]] }, // FB axis (F -> U)
  { R: (p) => [-p[1], p[0], p[2]] }, // RL axis (R -> U)
];
for (const v of VIEWS) {
  v.fm = fMapOf(v.R);
  const inv = new Array(6);
  for (let f = 0; f < 6; f++) inv[v.fm[f]] = f;
  v.inv = inv;
}
// Solve one cube in all three axes and return the shortest solution (moves in
// the original cube's frame). `perView` is the node budget per view. After the
// base pass, if the best is poor (20+), spend a deep depth-12 enumeration on
// the single most promising view (most candidates at the smallest lower
// bound) — that is where long-phase-1 / tiny-phase-2 decompositions hide.
// Returns {best, nodes}: the best moves (in the original frame) and nodes spent.
function solveBase(s, perView) {
  const cube = fromFacelets(s);
  if (!cube) return { best: null, nodes: 0 };
  if (isSolved(cube)) return { best: [], nodes: 0 };
  let best = null, nodes = 0;
  let deepView = null, deepCount = -1;
  for (const v of VIEWS) {
    const rs = rotFacelets(s, v.R, v.fm);
    const rc = fromFacelets(rs);
    if (!rc) continue;
    const r = solveView(rc, perView);
    nodes += r.nodes;
    if (r.minLB <= 18 && r.minCount > deepCount) { deepCount = r.minCount; deepView = v; }
    if (r.moves) {
      const mapped = r.moves.map(m => v.inv[(m / 3) | 0] * 3 + (m % 3));
      if (best === null || mapped.length < best.length) best = mapped;
      if (best.length <= 15) break;
    }
    if (nodes > perView * VIEWS.length) break;
  }
  if (best && best.length >= 20 && deepView) {
    const rs = rotFacelets(s, deepView.R, deepView.fm);
    const rc = fromFacelets(rs);
    if (rc) {
      const r2 = solveDeep12(rc, DEEP12_LIMIT);
      nodes += r2.nodes;
      if (r2.moves) {
        const mapped = r2.moves.map(m => deepView.inv[(m / 3) | 0] * 3 + (m % 3));
        if (mapped.length < best.length) best = mapped;
      }
    }
  }
  return { best, nodes };
}

// ------------------------------------------------------------------ driver
// Reads every /input/<id>/cube.txt, solves it, writes /output/<id>/solution.txt.
// Node-budgeted and deterministic: no wall-clock, no randomness. The total
// budget is shared across the set; easy cubes finish fast and leave nodes for
// the hard ones. Solutions are written incrementally — the base solution for
// each cube is written as soon as it is found, and the depth-13 pass rewrites
// a cube's file only when it improves it — so even a run cut short by the
// wall clock keeps the base score.
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR || '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR || '/output';
// Per-view node budget; three views per cube, ten cubes a set.
const PER_VIEW = 4_000_000;
const DEEP12_LIMIT = 20_000_000;
// Depth-13 pass: shared node budget across the set, per-axis cap, and the
// minimum remaining budget worth starting a job with. Axes are tried in
// FB, UD, RL order (FB won most on the practice set); cubes worst-first.
// V6 rescue values (V4: 580M / 100M / 60M): the 80M cap keeps the three
// depth-13 wins that fit in this budget, and 240M funds exactly those
// three jobs, for a ~21 s grade-local run instead of V4's ~39 s.
const DEEP13_BUDGET = 240_000_000;
const DEEP13_PER_AXIS = 80_000_000;
const DEEP13_MIN_START = 30_000_000;
const AXIS_ORDER = [1, 0, 2]; // FB, UD, RL
function writeSol(id, moves) {
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(mName).join(' ') + '\n');
}
function main() {
  initTables();
  const ids = readdirSync(INPUT_DIR).filter(d => /^[A-Za-z0-9_-]+$/.test(d)).sort();
  const cubes = [];
  for (const id of ids) {
    const inPath = join(INPUT_DIR, id, 'cube.txt');
    let s;
    try { s = readFileSync(inPath, 'utf8').trim(); } catch { continue; }
    const r = solveBase(s, PER_VIEW);
    const moves = r.best || [];
    cubes.push({ id, s, best: moves });
    writeSol(id, moves); // base solution on disk immediately
  }
  // Depth-13 jobs: worst cubes first (best length desc), axes FB, UD, RL.
  // A job is skipped when its cube is already near-optimal (<= 17), and the
  // pass stops when the shared budget can no longer fund a useful job.
  const jobs = [];
  for (const c of cubes) {
    if (c.best.length >= 19) for (const vi of AXIS_ORDER) jobs.push({ c, vi });
  }
  jobs.sort((a, b) =>
    (b.c.best.length - a.c.best.length) ||
    (AXIS_ORDER.indexOf(a.vi) - AXIS_ORDER.indexOf(b.vi)) ||
    (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0));
  let budget = DEEP13_BUDGET;
  for (const j of jobs) {
    if (budget < DEEP13_MIN_START) break;
    if (j.c.best.length <= 17) continue;
    const v = VIEWS[j.vi];
    const rs = rotFacelets(j.c.s, v.R, v.fm);
    const rc = fromFacelets(rs);
    if (!rc) continue;
    const cap = Math.min(DEEP13_PER_AXIS, budget);
    const r = solveDeep13(rc, cap, j.c.best.length);
    budget -= r.nodes;
    if (r.moves) {
      const mapped = r.moves.map(m => v.inv[(m / 3) | 0] * 3 + (m % 3));
      if (mapped.length < j.c.best.length) {
        j.c.best = mapped;
        writeSol(j.c.id, mapped); // improvement on disk immediately
      }
    }
  }
}
// Run only when executed as the program (node /bot/main.ts), not when imported.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
