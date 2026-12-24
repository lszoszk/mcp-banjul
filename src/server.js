/**
 * mcp-banjul shared server factory (used by index.js = stdio and http.js = Streamable HTTP).
 *
 * Tools over African Charter Researcher (https://lszoszk.github.io/african-charter-researcher/): paragraph-level search over the
 * decisions of the African Commission and the judgments, rulings, orders and separate opinions of the African Court
 * on Human and Peoples' Rights, the text of a decision, a citation check, and the filter vocabulary. Every result is
 * the VERBATIM text of the decision with a citation and a link to the PDF page, so any quotation can be checked.
 *
 * Config (env): DATA_BASE (default https://lszoszk.github.io/african-charter-researcher/), REFRESH_HOURS (6).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { C, ready, search, parse, citation, checkText, dtext, notesOf, fnHits, BODY, DATA_BASE } from './engine.js';
import { ask } from './ask.js';

// a search scans every paragraph once per word, and Node runs one request at a time: a query of hundreds of words
// (seconds of CPU) would hold up everyone else, so queries are kept to what a person would type
const MAX_QUERY = 500, MAX_TERMS = 20;

export const config = { DATA_BASE };
const ok = (text) => ({ content: [{ type: 'text', text }] });
const errResult = (text) => ({ content: [{ type: 'text', text }], isError: true });
const app = (d) => `${DATA_BASE}#doc-${d.id}`;
const pdf = (d, page) => d.url + (page ? `#page=${page}` : '');
// a resolution's paragraphs come from a web page (page 0): its part, preamble or operative, stands for the page
const where = (row) => (row[1] != null ? `para ${row[1]}` : row[2] === 0 ? (C.HEADS[row[3]] === 'Operative part' ? 'operative part' : 'preamble') : `page ${row[2]}`);

const SOURCE_NOTE =
  "Corpus: decisions of the African Commission on Human and Peoples' Rights (from its library) and English judgments, rulings, orders, advisory opinions and separate opinions of the African Court on Human and Peoples' Rights (from AJUDATA), plus the Commission's general comments and principles and guidelines (soft law) and its concluding observations on State reports and resolutions, and the decisions and general comments of the African Committee of Experts on the Rights and Welfare of the Child (ACERWC, from its website), split into their numbered paragraphs. Scanned decisions were read by OCR: check the PDF before quoting. ";

function metaLine(d) {
  return [d.au || d.t, d.num, d.st.join(', '), d.d ? dtext(d) : d.y, d.ia ? 'interprets ' + d.ia.join(', ') : null,
    d.themes && d.themes.length ? 'themes: ' + d.themes.map((t) => t.name).join(', ') : null, !d.mt && { fr: 'in French', pt: 'in Portuguese', ar: 'in Arabic' }[d.lang] || null,
    d.mt ? 'UNOFFICIAL MACHINE TRANSLATION from the French' : null].filter(Boolean).join(' · ');
}
// the decision's themes as labels of the UN's Universal Human Rights Index (UHRI), for searches of UN recommendations
// (for instance with the UN Human Rights Database connector's search_recommendations: same labels, country as UHRI writes it)
function uhriLine(d) {
  const th = new Set(), gr = new Set(), read = d.uhri && d.uhri.length;
  if (read) d.uhri.forEach((u) => (u.group ? gr : th).add(u.label + (u.para != null ? ` (para ${u.para})` : u.at != null ? ` (${where(C.PARAS[d.s + u.at])})` : '')));
  else for (const t of d.themes || []) if (t.uhri) { t.uhri[1].forEach((x) => th.add(x)); t.uhri[2].forEach((x) => gr.add(x)); }
  if (!th.size && !gr.size) return null;
  const cs = [...new Set(d.st.map((s) => C.UC[s]).filter(Boolean))];
  return `Same subjects in the UN's Universal Human Rights Index (UHRI${read ? ', read in the document by a language model' : ', equivalents of its themes'}): ${th.size ? 'themes ' + [...th].join('; ') : ''}${th.size && gr.size ? ' · ' : ''}${gr.size ? 'affected persons ' + [...gr].join('; ') : ''}${cs.length ? ` · UHRI country: ${cs.join(', ')}` : ''}`;
}
function findingsLine(d) {
  const f = [];
  const ev = (c) => (d.ev && d.ev[c] != null ? ` (para ${d.ev[c]})` : d.ek && d.ek[c] != null ? ` (${where(C.PARAS[d.s + d.ek[c]])})` : '');
  if (d.v.length) f.push(`violation: ${d.v.map((c) => c + ev(c)).join(', ')}`);
  if (d.nv.length) f.push(`no violation: ${d.nv.map((c) => c + ev(c)).join(', ')}`);
  const al = (d.al || []).filter((c) => !d.v.includes(c) && !d.nv.includes(c));
  if (al.length) f.push(`alleged, not decided: ${al.join(', ')}`);
  const how = d.fs === 'reader' ? `read from the whole decision by a language model, with the paragraph each rests on${[...d.v, ...d.nv].some((c) => !/^(Charter|ACRWC) /.test(c)) ? '; findings on other instruments extracted from the operative part' : ''}` : 'extracted from the operative part';
  return f.length ? `findings (${how}) and allegations, a research aid: ${f.join('; ')}` : null;
}

const filterSchema = {
  body: z.enum(['Commission', 'Court', 'Committee']).optional().describe('Only the African Commission, only the African Court, or only the African Committee of Experts on the Rights and Welfare of the Child (Committee, ACERWC).'),
  state: z.string().optional().describe('Respondent State, e.g. Tanzania, Kenya, "Côte d\'Ivoire".'),
  theme: z.string().optional().describe('Documents with a theme (substring of its name), e.g. "death penalty", "indigenous", "exhaustion of local remedies"; banjul_facets lists the themes. Themes were read by a language model from each decision, resolution and concluding observations (with a verified quotation), follow from an article found violated, or were set by hand for general comments and guidelines: a research aid.'),
  judge: z.string().optional().describe('Separate opinions and declarations by a judge of the Court (surname), e.g. "Ben Achour", "Niyungeko", "Bensaoula".'),
  year_from: z.number().int().optional(),
  year_to: z.number().int().optional(),
  type: z.array(z.string()).optional().describe('Kinds of decision (substring match), e.g. ["merits"], ["provisional measures"], ["admissibility"], ["separate opinion"].'),
  article: z.string().optional().describe('An article with a finding, e.g. "7" (African Charter), "ICCPR-14", "Maputo-4", "ACDEG-17".'),
  finding: z.enum(['any', 'violation', 'no_violation', 'alleged']).default('any').describe('With article: violation found, no violation found, either, or alleged (claimed by the complainant or ruled on).'),
  operative_only: z.boolean().default(false).describe('Search only the operative parts.'),
  include_opinions: z.boolean().default(true).describe('Include separate opinions of the Court.'),
  include_soft_law: z.boolean().default(true).describe("Include the Commission's general comments and principles and guidelines (soft law, e.g. the Robben Island and Luanda Guidelines)."),
  include_concluding_observations: z.boolean().default(true).describe("Include the Commission's concluding observations and recommendations on State reports (Article 62); the state filter then means the reporting State."),
  resolutions: z.enum(['substantive', 'all', 'none']).default('substantive').describe("The Commission's resolutions: 'substantive' (thematic, country and those adopting an instrument), 'all' (also the institutional ones: mandates, deadlines, studies) or 'none'. Resolutions are soft law and weigh less than decisions, general comments and guidelines."),
  include_translations: z.boolean().default(false).describe('Include the unofficial English machine translations of the documents published only in French (decisions and concluding observations of the Commission, decisions of the ACERWC); quote the French original.'),
};
const toFilter = (a) => ({
  body: a.body, state: a.state, judge: a.judge, theme: a.theme, year_from: a.year_from, year_to: a.year_to, types: a.type, article: a.article, finding: a.finding || 'any',
  operative_only: a.operative_only, opinions: a.include_opinions !== false, decisions: true, soft: a.include_soft_law !== false, co: a.include_concluding_observations !== false, resolutions: a.resolutions || 'substantive', translations: !!a.include_translations,
});

export function buildServer() {
  const server = new McpServer({ name: 'mcp-banjul', version: '1.0.0' });

  server.registerTool('banjul_search', {
    title: 'Search the African Commission, Court and ACERWC (paragraph level)',
    description: SOURCE_NOTE +
      'Full-text search over paragraphs. Query syntax as on the website: words must all appear in one paragraph (its footnotes included); "exact phrase"; OR between alternatives; NOT word or -word (also NOT or - before state:, case:, judge:, cites:, theme:); prefix* (at least 3 letters); field operators violation:7, nonviolation:2, article:7, alleged:7 (Charter; other instruments as violation:ICCPR-14), state:Kenya (a whole name: state:Niger is not Nigeria), case:245/02 or case:005/2013, judge:"Ben Achour" (separate opinions by a judge), cites:155/96 or cites:"Alex Thomas" or cites:"Robben Island" (documents citing a decision, a general comment, guidelines or a resolution), theme:"death penalty" (decisions with a theme), year:2015-2020, body:court (or commission, acerwc). Accents and capitals are ignored. An empty query lists decisions (newest first) matching the filters. Returns, for each hit, a citation with the paragraph number, the VERBATIM paragraph, the decision metadata and findings, the doc_id for banjul_get_decision, and links to the PDF page and to the website.',
    inputSchema: {
      query: z.string().default('').describe('e.g. "free legal assistance" violation:7, indigen* "ancestral land", expulsion state:Angola. At most 500 characters and 20 words or phrases.'),
      group: z.enum(['decision', 'paragraph']).default('paragraph').describe('paragraph = best paragraphs across decisions; decision = one entry per decision with its best paragraphs.'),
      sort: z.enum(['rel', 'new', 'old', 'cited']).optional().describe('rel = relevance (default with words), new = newest first, old = oldest first, cited = most cited by other documents first (leading cases).'),
      limit: z.number().int().min(1).max(50).default(10),
      offset: z.number().int().min(0).default(0),
      ...filterSchema,
    },
  }, async (a) => {
    try {
      await ready();
      if (a.query.length > MAX_QUERY) return errResult(`The query is too long (${a.query.length} characters, at most ${MAX_QUERY}). Search for the key words or a phrase.`);
      const P0 = parse(a.query), nTerms = P0.clauses.flat().length + P0.nots.length;
      if (nTerms > MAX_TERMS) return errResult(`The query has ${nTerms} words or phrases (at most ${MAX_TERMS}). Keep the key words; put alternatives in a few OR groups.`);
      const r = search(a.query, toFilter(a), a.sort || (a.query.trim() ? 'rel' : 'new'));
      const L = [];
      if (r.P.notes.length) L.push(`Note: ${r.P.notes.join('; ')}.`, '');
      if (r.mode === 'docs') {
        L.push(`${r.docs.length} decisions match (no search words, so decisions are listed). Showing ${r.docs.length ? a.offset + 1 : 0}–${Math.min(r.docs.length, a.offset + a.limit)}.`, '');
        r.docs.slice(a.offset, a.offset + a.limit).forEach((d, k) => {
          L.push(`${a.offset + k + 1}. ${citation(d, null)}`, metaLine(d));
          const f = findingsLine(d); if (f) L.push(f);
          L.push(`[doc_id: ${d.id} · ${d.c} paragraphs · PDF ${d.url} · ${app(d)}]`, '');
        });
        return ok(L.join('\n'));
      }
      const list = a.group === 'decision' ? r.groups : r.hits;
      L.push(`${r.hits.length} paragraphs in ${r.groups.length} decisions. Showing ${a.group === 'decision' ? 'decisions' : 'paragraphs'} ${list.length ? a.offset + 1 : 0}–${Math.min(list.length, a.offset + a.limit)} of ${list.length}.`, '');
      list.slice(a.offset, a.offset + a.limit).forEach((x, k) => {
        const hs = a.group === 'decision' ? x.hits.slice(0, 3) : [x];
        const d = x.d;
        L.push(`${a.offset + k + 1}. ${citation(d, a.group === 'decision' ? null : C.PARAS[x.i])}`, metaLine(d));
        const f = findingsLine(d); if (f) L.push(f);
        if (a.group === 'decision' && x.hits.length > 3) L.push(`${x.hits.length} matching paragraphs in this decision; the best 3:`);
        for (const h of hs) {
          const row = C.PARAS[h.i], head = C.HEADS[row[3]];
          L.push(`— ${where(row)}${head ? ` [section: ${head}]` : ''}${d.op >= 0 && h.i >= d.s + d.op && h.i < d.s + (d.oz || d.c) ? ' [operative part]' : ''}: ${row[4]}`);
          fnHits(h.i, r.P).forEach(([n, t]) => L.push(`   footnote ${n}: ${t}`));
        }
        L.push(`[doc_id: ${d.id} · ${C.PARAS[hs[0].i][2] === 0 ? `web page: ${d.url}` : `PDF page ${C.PARAS[hs[0].i][2]}: ${pdf(d, C.PARAS[hs[0].i][2])}`} · ${app(d)}]`, '');
      });
      if (!list.length) L.push('No paragraph matches. Drop a word, use OR or a prefix*, or widen the filters.');
      return ok(L.join('\n'));
    } catch (e) { return errResult(`banjul_search failed: ${e.message}`); }
  });

  server.registerTool('banjul_get_decision', {
    title: 'Get a decision: metadata, findings and verbatim paragraphs',
    description: SOURCE_NOTE + 'Full record of one decision, general comment, guidelines or concluding observations by doc_id (from banjul_search): metadata, findings, separate opinions or the decision an opinion belongs to, the decisions, general comments and guidelines it cites and the decisions that cite it (with paragraphs), and the VERBATIM paragraphs (with the footnotes each paragraph holds), optionally a range of paragraph numbers or the operative part only. Long decisions are returned in pages of at most 80 paragraphs: use offset (the reply gives the value for the next page).',
    inputSchema: {
      doc_id: z.string().describe('e.g. AfCHPR-D604 or ACHPR-ohebxf4guq-0'),
      from_para: z.number().int().optional().describe('First paragraph number to return.'),
      to_para: z.number().int().optional().describe('Last paragraph number to return.'),
      offset: z.number().int().min(0).optional().describe('Skip this many paragraphs of the selection (for the next page of a long document; also works where paragraphs have no numbers).'),
      operative_only: z.boolean().default(false),
    },
  }, async (a) => {
    try {
      await ready();
      const d = C.BY_ID[a.doc_id];
      if (!d) return errResult(`No decision with doc_id ${a.doc_id}. Use banjul_search to find one.`);
      const L = [citation(d, null), BODY[d.b], metaLine(d)];
      if (d.sess) L.push(`session: ${d.sess}`);
      const f = findingsLine(d); if (f) L.push(f);
      const u = uhriLine(d); if (u) L.push(u);
      if (d.mt && C.BY_ID[d.orig]) L.push(`This is an UNOFFICIAL machine translation. Quote the French original: doc_id ${d.orig}.`);
      if (d.sup) L.push(d.sup[1] ? `${d.sup[0]} ${d.sup[1]}: ${d.sup[2]}` : d.sup[0]);
      if (d.tr) L.push(`An unofficial English machine translation exists: doc_id ${d.tr}.`);
      if (d.dec && C.BY_ID[d.dec]) L.push(`Separate opinion on: ${citation(C.BY_ID[d.dec], null)} (doc_id ${d.dec})`);
      const ops = (C.OPS_OF[d.id] || []).map((i) => C.DOCS[i]);
      if (ops.length) L.push(`Separate opinions: ${ops.map((o) => `${o.au || o.t} (doc_id ${o.id})`).join('; ')}`);
      const lab = (o, k) => { const row = C.PARAS[o.s + k]; return row ? (row[1] != null ? `para ${row[1]}` : `p. ${row[2]}`) : ''; };
      // an entry: [document, positions, those where the citation is in a footnote, those where it is in the text]
      const labs = (o, [, ks, f, t]) => ks.map((k) => lab(o, k) + (f && f.includes(k) ? (t.includes(k) ? ' (text and footnote)' : ' (footnote)') : '')).join(', ');
      const short = (o) => `${o.name}, ${o.t.toLowerCase()}${o.y ? ', ' + o.y : ''} (doc_id ${o.id})`;
      const instr = (k) => k === 'soft' || k === 'res';
      const cd = (d.ct || []).filter(([b]) => !instr(C.DOCS[b].kind)), cs = (d.ct || []).filter(([b]) => instr(C.DOCS[b].kind));
      if (cd.length) L.push(`Cites ${cd.length} decision(s) of the Commission or the Court (found automatically): ${cd.slice(0, 40).map((e) => `${short(C.DOCS[e[0]])} in ${labs(d, e)}`).join('; ')}${cd.length > 40 ? '; …' : ''}`);
      if (cs.length) L.push(`Cites ${cs.length} general comment(s), guidelines or resolutions (found automatically): ${cs.map((e) => `${short(C.DOCS[e[0]])} in ${labs(d, e)}`).join('; ')}`);
      const law = (k) => k === 'decision' || k === 'opinion', by = (arr, what) => { if (arr.length) L.push(`Cited by ${arr.length} ${what} (found automatically): ${arr.slice(0, 40).map((e) => `${short(C.DOCS[e[0]])} at ${labs(C.DOCS[e[0]], e)}`).join('; ')}${arr.length > 40 ? '; …' : ''}`); };
      by((d.cb || []).filter(([a]) => law(C.DOCS[a].kind)), 'decision(s) and separate opinion(s)');
      by((d.cb || []).filter(([a]) => !law(C.DOCS[a].kind)), 'resolution(s) and other document(s)');
      L.push(`PDF: ${d.url} · website: ${app(d)} · text from ${d.src === 'ocr' ? 'OCR of a scan' : "the PDF's text layer"}`, '');
      const opOnly = a.operative_only && d.op >= 0;
      if (a.operative_only && d.op < 0) L.push('No operative part was detected in this decision; all paragraphs follow.');
      const rows = [];
      for (let i = d.s; i < d.s + d.c; i++) {
        const row = C.PARAS[i];
        if (opOnly && (i < d.s + d.op || i >= d.s + (d.oz || d.c))) continue;
        if (a.from_para != null && row[1] != null && row[1] < a.from_para) continue;
        if (a.to_para != null && row[1] != null && row[1] > a.to_para) continue;
        rows.push(i);
      }
      const off = a.offset || 0, shown = rows.slice(off, off + 80);
      let lastHead = -1;
      for (const i of shown) {
        const row = C.PARAS[i];
        if (d.op >= 0 && i === d.s + d.op) L.push('--- operative part ---');
        if (row[3] && row[3] !== lastHead) { L.push(`[section: ${C.HEADS[row[3]]}]`); lastHead = row[3]; }
        L.push(`${where(row)}${row[2] === 0 ? '' : ` (PDF p. ${row[2]})`}: ${row[4]}`);
        notesOf(row).forEach(([n, t]) => L.push(`   footnote ${n}: ${t}`));
      }
      if (off && !shown.length) L.push(`No paragraphs after offset ${off}: the selection has ${rows.length}.`);
      if (rows.length > off + shown.length) L.push('', `${rows.length - off - shown.length} more paragraphs: call again with the same arguments and offset = ${off + shown.length}.`);
      return ok(L.join('\n'));
    } catch (e) { return errResult(`banjul_get_decision failed: ${e.message}`); }
  });

  server.registerTool('banjul_check', {
    title: 'Check citations of the African Commission, Court and ACERWC in a text',
    description: SOURCE_NOTE + 'Finds the citations in a text (communication numbers "Communication 245/02", application numbers "Application No. 005/2013", advisory requests "Request No. 001/2016", ACERWC communications "Communication No. 0012/Com/001/2019", names "X v State", "X, cited above") and checks each: does the number exist and match the name, which decision of the case is meant (by date, year or kind), does the pinpointed paragraph exist, and does a quotation next to the citation match the decision word for word. Status per citation: ok, warn (check it), bad (not found), amb (ambiguous), out (outside this database, e.g. ECOWAS Court). Use it on your own draft answer before giving it.',
    inputSchema: {
      text: z.string().min(1).describe('The text to check (up to about 30,000 characters).'),
      compare_quotes: z.boolean().default(true),
    },
  }, async (a) => {
    try {
      await ready();
      const res = checkText(a.text.slice(0, 30000), a.compare_quotes);
      const cut = a.text.length > 30000 ? `Only the first 30,000 of ${a.text.length.toLocaleString('en')} characters were checked; check the rest in another call.` : '';
      if (!res.length) return ok(`${cut ? cut + '\n' : ''}No citation of the African Commission, Court or ACERWC found. The check looks for communication, application and request numbers and for names in the form "X v State".`);
      const cnt = { ok: 0, warn: 0, bad: 0, amb: 0, out: 0 }; res.forEach((x) => cnt[x.r.st]++);
      const L = [`${res.length} citations: ${cnt.ok} ok, ${cnt.warn} to check, ${cnt.bad} not found, ${cnt.amb} ambiguous, ${cnt.out} outside this database.`, ''];
      res.forEach(({ cited, r }, k) => {
        L.push(`${k + 1}. [${r.st}] ${cited}`);
        if (r.doc) L.push(`   → ${citation(r.doc, null)} (doc_id ${r.doc.id})`);
        r.msgs.forEach((m) => L.push(`   - ${m}`));
        (r.qres || []).forEach((q) => L.push(`   - [${q.st}] ${q.msg}`));
        if (r.st === 'amb' && r.cands.length) r.cands.slice(0, 6).forEach((c) => L.push(`   · candidate: ${c.t}, ${c.d ? dtext(c) : c.y} (doc_id ${c.id})`));
      });
      if (cut) L.splice(1, 0, cut);
      L.push('', 'A citation marked ok has been matched, not proofread: read the paragraph before relying on it.');
      return ok(L.join('\n'));
    } catch (e) { return errResult(`banjul_check failed: ${e.message}`); }
  });

  server.registerTool('banjul_ask', {
    title: 'Ask: search the African human rights system by meaning, by kind and weight of the source',
    description: SOURCE_NOTE + 'Search by meaning for a question in plain language (any wording, also French): finds the paragraphs that answer it even without the same words, by their voyage-4-large vectors together with a word search, reranked by Voyage rerank-3. Results come in sections by the kind and weight of the source, in this order: case law (decisions and judgments of the African Commission, the African Court and the ACERWC, and advisory opinions), separate opinions, general comments and guidelines, concluding observations, resolutions (soft law that weighs less than decisions). Each section lists up to five documents with their best paragraphs VERBATIM, a citation and the doc_id for banjul_get_decision; a section appears only if a paragraph reaches a minimum relevance. When you answer, say which kind of source supports each point. For exact words, phrases or operators use banjul_search.',
    inputSchema: {
      question: z.string().min(3).max(500).describe('The question, e.g. "Can a State impose the death penalty as a mandatory sentence?", "eviction of an indigenous community from its ancestral land".'),
      body: filterSchema.body, state: filterSchema.state, year_from: filterSchema.year_from, year_to: filterSchema.year_to, resolutions: filterSchema.resolutions,
    },
  }, async (a) => {
    try {
      await ready();
      const F = { body: a.body, state: a.state, year_from: a.year_from, year_to: a.year_to, opinions: true, decisions: true, soft: true, co: true, resolutions: a.resolutions || 'substantive', translations: false, finding: 'any' };
      const r = await ask(a.question, F);
      const L = [`Ask (${r.mode}${r.reranked ? ', reranked' : ''}): ${r.question}`];
      r.notes.forEach((n) => L.push(`note: ${n}`));
      for (const s of r.sections) {
        L.push('', `## ${s.label} — ${s.about}`);
        if (!s.docs.length) { L.push('(nothing relevant enough)'); continue; }
        s.docs.forEach((x, k) => {
          L.push(`${k + 1}. ${citation(x.doc, null)} [doc_id ${x.doc.id}${x.score != null ? `, relevance ${x.score.toFixed(2)}` : ''}]`);
          x.paras.forEach((p) => L.push(`   ${where(p.row)}${p.row[2] ? ` (PDF p. ${p.row[2]})` : ''}: ${p.row[4]}`));
        });
      }
      return ok(L.join('\n'));
    } catch (e) { return errResult(`banjul_ask failed: ${e.message}`); }
  });

  server.registerTool('banjul_facets', {
    title: 'Corpus figures and filter values',
    description: SOURCE_NOTE + 'Corpus size and the values the filters of banjul_search accept: bodies, kinds of decision, respondent States, articles with findings (with counts), the most cited decisions, judges who wrote separate opinions, years.',
    inputSchema: {},
  }, async () => {
    try {
      await ready();
      const docs = C.DOCS.filter((d) => !d.mt);
      const cnt = (key) => { const m = {}; docs.forEach((d) => [].concat(key(d)).forEach((v) => { if (v) m[v] = (m[v] || 0) + 1; })); return Object.entries(m).sort((x, y) => y[1] - x[1]); };
      const ys = docs.map((d) => d.y).filter(Boolean);
      const L = [
        `Corpus built ${C.INFO.built}: ${docs.length} documents with ${docs.reduce((n, d) => n + d.c, 0).toLocaleString('en')} paragraphs, plus unofficial English machine translations of ${C.INFO.mt || 0} French-only documents; years ${Math.min(...ys)}–${Math.max(...ys)}. Data loaded ${C.loadedAt.toISOString()}.`,
        '', 'body: ' + cnt((d) => d.b).map(([k, n]) => `${k} (${n})`).join(', '),
        '', 'type: ' + cnt((d) => `${d.b}: ${d.t}`).map(([k, n]) => `${k} (${n})`).join('; '),
        '', 'state: ' + cnt((d) => d.st).map(([k, n]) => `${k} (${n})`).join(', '),
        '', 'article (decisions with a finding; Charter unless named): ' + cnt((d) => [...d.codes]).map(([k, n]) => `${k.replace(/^Charter /, '')} (${n})`).join(', '),
        '', 'most cited (documents citing them): ' + docs.filter((d) => d.ncb && d.kind === 'decision').sort((a, b) => b.ncb - a.ncb).slice(0, 15).map((d) => `${d.name}, ${d.t.toLowerCase()}, ${d.y} [${d.id}] (${d.ncb})`).join('; '),
        '', "general comments and guidelines of the Commission and the ACERWC (documents citing them): " + docs.filter((d) => d.kind === 'soft').sort((a, b) => (b.ncb - a.ncb) || (a.i - b.i)).map((d) => `${d.b === 'Committee' ? 'ACERWC: ' : ''}${d.name}${d.y ? ', ' + d.y : ''} [${d.id}] (${d.ncb})`).join('; '),
        '', 'theme (documents with it: decisions, resolutions, concluding observations, general comments and guidelines; read by a language model, following from an article found violated, or set by hand): ' + cnt((d) => d.themes.map((t) => t.name)).map(([k, n]) => `${k} (${n})`).join(', '),
        '', 'theme → the same subjects in the UN\'s Universal Human Rights Index (UHRI: themes; affected persons): ' + C.THEMES.map(([n], i) => { const u = C.UHRI[i]; return u && (u[1].length || u[2].length) ? `${n} → ${[...u[1], ...u[2].map((g) => g + ' (persons)')].join('; ')}` : `${n} → none`; }).join(' | '),
        '', 'judge (separate opinions and declarations of the Court): ' + cnt((d) => (d.aus ? d.aus.split(' · ')[1].split(', ') : [])).map(([k, n]) => `${k} (${n})`).join(', '),
      ];
      return ok(L.join('\n'));
    } catch (e) { return errResult(`banjul_facets failed: ${e.message}`); }
  });

  return server;
}
