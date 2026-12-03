/**
 * Ask: search by meaning, with the results in sections by the kind and weight of the source.
 *
 * Paragraphs are found by two arms: their voyage-4-large vectors (built by afhr_pilot_2026-11/ask/embed.py, one per
 * paragraph, loaded from ASK_DIR) against the question's vector, and BM25 over their words (case numbers, articles, rare
 * terms). The two rankings are fused (RRF); a pool with a minimum share for each kind of document goes to the Voyage
 * reranker (rerank-3); the paragraphs are then grouped by document within five sections: case law (decisions and
 * judgments of the Commission, the Court and the ACERWC, advisory opinions), separate opinions, general comments and
 * guidelines, concluding observations, resolutions. Within case law a small prior favours decisions on the merits and
 * decisions cited by others. A section shows only documents whose best paragraph reaches a minimum score. Without a key
 * or vectors the search falls back to BM25 alone and says so.
 *
 * Env: ASK_DIR (vectors.i8 + keys.json), VOYAGE_API_KEY (or VOYAGE_KEY_FILE), ASK_RERANK (default rerank-3).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { C, fold, docPass, parse } from './engine.js';

const RERANK_MODEL = process.env.ASK_RERANK || 'rerank-3';
const SECTIONS = [
  ['case', 'Case law', 'Decisions and judgments of the African Commission, the African Court and the ACERWC, and advisory opinions'],
  ['opinion', 'Separate opinions', 'Separate and dissenting opinions and declarations of judges of the Court'],
  ['soft', 'General comments and guidelines', 'General comments of the Commission and the ACERWC, principles and guidelines of the Commission'],
  ['co', 'Concluding observations', "The Commission's concluding observations on State reports"],
  ['res', 'Resolutions', "Resolutions of the Commission (soft law adopted by the Commission; less weight than its decisions)"],
];
const QUOTA = { case: 50, opinion: 10, soft: 20, co: 10, res: 10 };  // places in the reranker's pool (100)
const SHOW = { docs: 5, paras: 3 }, MIN_SCORE = 0.55;  // documents per section, paragraphs per document, lowest score shown
export const sectionOf = (d) => (d.kind === 'decision' ? 'case' : d.kind);

const A = { ready: false, vec: null, dim: 0, scale: 1, rows: null, note: '' };
const STOP = new Set(('the a an and or not of to in for on with at by from as is are was were be been this that these those it its his her their which '
  + 'who whom what when where why how any all such may must shall will would should can could has have had no nor than other also into under '
  + 'le la les de des du et en un une est que qui dans pour par sur au aux ce cette ou ne pas').split(' '));
const toks = (s) => (fold(s).match(/[a-z0-9]{2,}/g) || []).filter((w) => !STOP.has(w));

/* ---------- loading: vectors and the BM25 index ---------- */
export function loadAsk() {
  const t0 = Date.now();
  A.ready = false; A.vec = null; A.note = ''; A.loadedFor = C.loadedAt;
  // which rows are searched: original texts of 60 characters or more (as embed.py)
  const rows = [];
  for (const d of C.DOCS) if (!d.mt) for (let i = d.s; i < d.s + d.c; i++) if (C.PARAS[i][4].length >= 60) rows.push(i);
  const dir = process.env.ASK_DIR;
  let vrow = null;
  if (dir && fs.existsSync(path.join(dir, 'keys.json'))) {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8'));
    const buf = fs.readFileSync(path.join(dir, 'vectors.i8'));
    const all = new Int8Array(buf.buffer, buf.byteOffset, buf.length);
    // keep the vectors whose paragraph still exists with the same text; their rows in the current data
    const keep = [], at = [];
    meta.keys.forEach((k, j) => {
      const [id, pos] = [k.slice(0, k.lastIndexOf('#')), +k.slice(k.lastIndexOf('#') + 1)];
      const d = C.BY_ID[id];
      if (!d || pos >= d.c) return;
      const g = d.s + pos;
      if (crypto.createHash('sha1').update(C.PARAS[g][4]).digest('hex').slice(0, 16) !== meta.hash[j]) return;
      keep.push(j); at.push(g);
    });
    A.dim = meta.dim; A.scale = meta.scale;
    A.vec = new Int8Array(keep.length * A.dim);
    keep.forEach((j, n) => A.vec.set(all.subarray(j * A.dim, (j + 1) * A.dim), n * A.dim));
    vrow = Int32Array.from(at);
    if (keep.length < rows.length) A.note = `${rows.length - keep.length} paragraphs have no vector yet (new or changed since the vectors were built)`;
  } else A.note = 'no vectors loaded: search by words only';
  A.vrow = vrow;
  // BM25: term ids, document frequencies, then postings in typed arrays
  const df = new Map(), lens = new Uint16Array(rows.length);
  rows.forEach((g, r) => { const tk = toks(C.PARAS[g][4]); lens[r] = Math.min(tk.length, 65535); new Set(tk).forEach((w) => df.set(w, (df.get(w) || 0) + 1)); });
  const tid = new Map(); let off = 0;
  const start = new Int32Array(df.size + 1);
  [...df.keys()].forEach((w, i) => { tid.set(w, i); start[i] = off; off += df.get(w); });
  start[df.size] = off;
  const prow = new Int32Array(off), ptf = new Uint16Array(off), fill = start.slice(0, df.size);
  rows.forEach((g, r) => {
    const c = new Map(); for (const w of toks(C.PARAS[g][4])) c.set(w, (c.get(w) || 0) + 1);
    for (const [w, n] of c) { const i = tid.get(w); prow[fill[i]] = r; ptf[fill[i]] = Math.min(n, 65535); fill[i]++; }
  });
  Object.assign(A, { rows: Int32Array.from(rows), lens, avg: lens.reduce((a, b) => a + b, 0) / rows.length, tid, start, prow, ptf, rowOf: new Map() });
  rows.forEach((g, r) => A.rowOf.set(g, r));
  A.ready = true;
  console.error(`[ask] ${rows.length} paragraphs, ${df.size} terms, ${A.vec ? A.vec.length / A.dim : 0} vectors, ${Date.now() - t0} ms`);
}

function bm25(q, ok, limit = 200) {
  const k1 = 1.2, b = 0.75, N = A.rows.length, score = new Map();
  for (const w of new Set(toks(q))) {
    const i = A.tid.get(w); if (i === undefined) continue;
    const n = A.start[i + 1] - A.start[i], idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
    for (let p = A.start[i]; p < A.start[i + 1]; p++) {
      const r = A.prow[p]; if (!ok(A.rows[r])) continue;
      const tf = A.ptf[p], s = idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * A.lens[r] / A.avg));
      score.set(r, (score.get(r) || 0) + s);
    }
  }
  return [...score.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit).map(([r]) => A.rows[r]);
}

function dense(qv, ok, limit = 400) {
  const n = A.vec.length / A.dim, best = [];  // a small sorted list of [score, row]
  let floor = -Infinity;
  for (let j = 0; j < n; j++) {
    const g = A.vrow[j]; if (!ok(g)) continue;
    let s = 0; const o = j * A.dim;
    for (let t = 0; t < A.dim; t++) s += qv[t] * A.vec[o + t];
    if (best.length < limit || s > floor) {
      best.push([s, g]);
      if (best.length > limit * 2) { best.sort((a, b) => b[0] - a[0]); best.length = limit; floor = best[limit - 1][0]; }
    }
  }
  return best.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, g]) => g);
}

/* ---------- Voyage ---------- */
function voyageKey() {
  if (process.env.VOYAGE_API_KEY) return process.env.VOYAGE_API_KEY.trim();
  const f = process.env.VOYAGE_KEY_FILE;
  return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '';
}
async function voyage(url, body) {
  const key = voyageKey(); if (!key) throw new Error('no Voyage key');
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (r.ok) return r.json();
    if (r.status !== 429 || attempt) throw new Error(`Voyage ${r.status}`);
    await new Promise((res) => setTimeout(res, 1500));
  }
}
const embedQuery = async (q) => (await voyage('https://api.voyageai.com/v1/embeddings', { input: [q], model: 'voyage-4-large', input_type: 'query', output_dimension: A.dim })).data[0].embedding;
const rerank = async (q, docs, model = RERANK_MODEL) => (await voyage('https://api.voyageai.com/v1/rerank', { query: q.slice(0, 2000), documents: docs, model })).data;

/* ---------- the question ---------- */
const PRIOR = (d) => {  // within case law only: merits and frequently cited decisions first, orders last
  if (sectionOf(d) !== 'case') return 0;
  const t = d.t.toLowerCase();
  return (/merits|advisory opinion/.test(t) ? 0.03 : /order|struck out|withdrawn/.test(t) ? -0.05 : 0) + 0.01 * Math.log2(1 + (d.ncb || 0));
};

// opts (for evaluation): dense, bm25, rerank (booleans, default true), rerankModel, exclude (case numbers or ids left out)
export async function ask(question, F, opts = {}) {
  if (!A.ready || A.loadedFor !== C.loadedAt) loadAsk();  // the data reloads every few hours: rebuild on new data
  const q = question.trim().slice(0, 1000);
  const P = parse('');
  const ex = opts.exclude ? new Set(opts.exclude) : null;
  const ok = (g) => { const d = C.DOCS[C.PARAS[g][0]]; return docPass(d, F, P) && !(ex && (ex.has(d.id) || ex.has(d.num) || (d.dec && ex.has(d.dec)))); };
  const notes = A.note ? [A.note] : [];
  let dRank = [];
  if (A.vec && opts.dense !== false) {
    try { const qv = await embedQuery(q); dRank = dense(qv, ok); } catch (e) { notes.push(`search by meaning unavailable (${e.message}): words only`); }
  }
  const bRank = opts.bm25 === false ? [] : bm25(q, ok);
  // reciprocal rank fusion of the two arms
  const fused = new Map();
  dRank.forEach((g, i) => fused.set(g, (fused.get(g) || 0) + 1 / (60 + i)));
  bRank.forEach((g, i) => fused.set(g, (fused.get(g) || 0) + 1 / (60 + i)));
  const order = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
  // the reranker's pool: the best of each section up to its quota
  const pool = [], took = {};
  for (const g of order) { const s = sectionOf(C.DOCS[C.PARAS[g][0]]); if ((took[s] || 0) < QUOTA[s]) { pool.push(g); took[s] = (took[s] || 0) + 1; } }
  let scored;
  try {
    if (opts.rerank === false) throw new Error('off');
    const rr = await rerank(q, pool.map((g) => C.PARAS[g][4].slice(0, 1500)), opts.rerankModel);
    scored = rr.map((x) => ({ g: pool[x.index], s: x.relevance_score }));
  } catch (e) {
    if (A.vec && e.message !== 'off') notes.push(`reranking unavailable (${e.message}): order of the first search`);
    scored = pool.map((g, i) => ({ g, s: null, i }));
  }
  // group by document within each section
  const out = SECTIONS.map(([key, label, about]) => ({ key, label, about, docs: [] }));
  const bySec = Object.fromEntries(out.map((s) => [s.key, s]));
  const docs = new Map();
  for (const x of scored) {
    const d = C.DOCS[C.PARAS[x.g][0]];
    const sc = x.s == null ? null : x.s + PRIOR(d);
    if (!docs.has(d.id)) docs.set(d.id, { d, best: sc, paras: [] });
    const e = docs.get(d.id);
    e.paras.push({ g: x.g, s: x.s }); if (sc != null && (e.best == null || sc > e.best)) e.best = sc;
  }
  const ranked = [...docs.values()].sort((a, b) => (b.best ?? -1) - (a.best ?? -1));
  for (const e of ranked) {
    if (e.best != null && e.best < MIN_SCORE) continue;
    const sec = bySec[sectionOf(e.d)];
    if (sec.docs.length >= SHOW.docs) continue;
    e.paras.sort((a, b) => (b.s ?? 0) - (a.s ?? 0));
    sec.docs.push({ doc: e.d, score: e.best, paras: e.paras.slice(0, SHOW.paras).map((p) => ({ row: C.PARAS[p.g], g: p.g, score: p.s })) });
  }
  return { question: q, sections: out, notes, mode: A.vec && dRank.length ? 'meaning and words' : 'words only', reranked: scored.some((x) => x.s != null) };
}
