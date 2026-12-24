/**
 * Search and citation-check engine of African Charter Researcher, for Node.
 *
 * The same logic as the website (https://lszoszk.github.io/african-charter-researcher/, site/template.html in the build
 * folder): query parsing with phrases, OR, NOT, prefix* and field operators; document filters; paragraph scoring;
 * citation finding and checking. It runs on the same data, which it loads from the published site (docs.json and the
 * paragraph shards p*.json), so the assistant and the website give the same results.
 */
import https from 'node:https';
import http from 'node:http';

export const DATA_BASE = (process.env.DATA_BASE || 'https://lszoszk.github.io/african-charter-researcher/').replace(/\/?$/, '/');
const REFRESH_MS = Number(process.env.REFRESH_HOURS || 6) * 3600 * 1000;

export const C = { DOCS: [], HEADS: [], INFO: {}, KNOWN: {}, PARAS: [], FOLD: [], FNOTES: [], BY_ID: {}, NUMIX: {}, OPS_OF: {}, loadedAt: null };

function getJson(url) {
  const lib = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    lib.get(url, { headers: { accept: 'application/json' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`${res.statusCode} for ${url}`)); }
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      res.on('error', reject);
    }).on('error', reject).setTimeout(60000, function () { this.destroy(new Error('timeout')); });
  });
}

export const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[‘’ʼ`´]/g, "'").replace(/[“”«»]/g, '"');
// a State as it is named in the data or in a query: 'The Gambia' = 'Gambia', 'DRC' = 'DR Congo'; matched as a whole name, so that
// state:Niger is not Nigeria and state:Sudan is not South Sudan
const ST_ALIAS = { drc: 'dr congo', 'democratic republic of the congo': 'dr congo', 'democratic republic of congo': 'dr congo', 'arab republic of egypt': 'egypt',
  swaziland: 'eswatini', 'western sahara': 'sahrawi', 'ivory coast': "cote d'ivoire", 'cape verde': 'cabo verde', 'republic of congo': 'congo republic',
  'republic of the congo': 'congo republic', 'united republic of tanzania': 'tanzania' };
export const canonSt = (s) => { const f = fold(s).replace(/^the\s+/, '').trim(); return ST_ALIAS[f] || f; };
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const dtext = (d) => d.d ? `${+d.d.slice(8, 10)} ${MONTHS[+d.d.slice(5, 7) - 1]} ${d.d.slice(0, 4)}` : (d.y ? String(d.y) : '');
export const BODY = { Court: "African Court on Human and Peoples' Rights", Commission: "African Commission on Human and Peoples' Rights",
  Committee: 'African Committee of Experts on the Rights and Welfare of the Child' };

const STOPN = new Set('and of the for on behalf de des du la le et others other another v republic united federal democratic kingdom state'.split(' '));
// full names of applicants that the sources give only in short ('SERAC v Nigeria')
// the other names of a case (build_site.py, NAMES), by number; the ACERWC's and the advisory requests' numbers are not those of the Court
const otherNames = (d, names) => (/\/Com\/|^Request/.test(d.num) ? '' : (d.num.match(/\d+\/\d+/g) || []).map((n) => names[n] || '').join(' '));
// one spelling for the words that vary ('Centre'/'Center', 'Democratic Republic of the Congo'/'DRC')
const NORM_W = { centre: 'center', organisation: 'organization', defence: 'defense' };
const nameTokens = (s) => fold(s).replace(/democratic republic of (?:the )?congo|\bdr congo\b/g, 'drc').replace(/\([^)]*\)/g, (m) => ' ' + m.slice(1, -1) + ' ')
  .split(/[^a-z0-9]+/).map((w) => NORM_W[w] || w).filter((w) => w.length > 2 && !STOPN.has(w));

export async function load() {
  const data = await getJson(DATA_BASE + 'docs.json');
  const PARAS = new Array(data.info.paras), FOLD = new Array(data.info.paras), FNOTES = [];  // FNOTES: the footnotes of a paragraph, folded, searched with its text
  for (const sh of data.info.shards) {
    const js = await getJson(DATA_BASE + sh.f);
    js.rows.forEach((row, k) => { PARAS[js.start + k] = row; FOLD[js.start + k] = fold(row[4]); if (row[5]) FNOTES[js.start + k] = notesOf(row).map(([, t]) => fold(t)); });
  }
  const DOCS = data.docs;
  const BY_ID = {}, NUMIX = {}, OPS_OF = {}, STATES = new Set();
  DOCS.forEach((d, i) => {
    d.i = i; d.fst = fold(d.st.join(' | ')); d.cst = new Set(d.st.map(canonSt)); d.cst.forEach((x) => STATES.add(x)); d.fnum = fold(d.num + ' ' + d.id); d.fau = fold(d.au || ''); d.codes = new Set([...d.v, ...d.nv]);
    d.themes = (d.th || []).map(([t, n, k]) => ({ name: (data.themes || [])[t][0], para: n, at: k, uhri: (data.uhri || [])[t] || null })); d.fth = fold(d.themes.map((t) => t.name).join(' | '));
    d.uhri = (d.uh || []).map(([i, n, k]) => ({ label: data.ul[i][0], group: data.ul[i][1] === 'g', para: n, at: k }));   // UHRI labels read in the document
    const [a, b] = d.name.split(' v '); d.appTok = nameTokens((a || '') + ' ' + otherNames(d, data.names || {})); d.respFold = fold(b || '');
    BY_ID[d.id] = d;
    if (d.dec) (OPS_OF[d.dec] = OPS_OF[d.dec] || []).push(i);
    // numbers: '005/2013' (Court), '245/02' (Commission), 'req:001/2021' (advisory requests, which share the Court's numbering),
    // 'acerwc:21' (the ACERWC's 'Communication No. 0021/Com/003/2022')
    if (!d.mt) d.num.replace(/^(App\. Nos?\.|Communications?(?:\s+No\.)?|Request\s+No\.)\s*/, '').split(/,\s*/).forEach((n) => {
      const ac = /^(\d{1,4})\/Com\//.exec(n), key = ac ? `acerwc:${+ac[1]}` : /^Request/.test(d.num) ? `req:${n}` : n;
      if (n) (NUMIX[key] = NUMIX[key] || []).push(i);
    });
  });
  DOCS.forEach((d) => { d.ncb = (d.cb || []).length; d.fct = fold((d.ct || []).map(([b]) => DOCS[b].num + ' ' + DOCS[b].name).join(' | ')); });
  Object.assign(C, { DOCS, STATES, THEMES: data.themes || [], UHRI: data.uhri || [], UC: data.uc || {}, HEADS: data.heads, INFO: data.info, KNOWN: data.known || {}, PARAS, FOLD, FNOTES, BY_ID, NUMIX, OPS_OF, loadedAt: new Date() });
  return C;
}

let loading = null;
export async function ready() {
  if (!C.loadedAt) { loading = loading || load().finally(() => { loading = null; }); await loading; }
  else if (Date.now() - C.loadedAt.getTime() > REFRESH_MS && !loading) {
    loading = load().catch((e) => console.error('[banjul] refresh failed, keeping the old data:', e.message)).finally(() => { loading = null; });
  }
  return C;
}

/* ---------- query parsing (as on the website) ---------- */
const INSTR = { charter: 'Charter', achpr: 'Charter', iccpr: 'ICCPR', icescr: 'ICESCR', udhr: 'UDHR', acdeg: 'ACDEG', ecowas: 'ECOWAS', acrwc: 'ACRWC', acerwc: 'ACRWC', maputo: 'Maputo', cedaw: 'CEDAW', crc: 'CRC', vccr: 'VCCR', protocol: 'Protocol' };
export function artCode(s) {
  const m = /^([a-z]+)?[-_ ]?(\d{1,3})/i.exec(String(s).trim());
  if (!m) return null;
  return `${m[1] ? (INSTR[m[1].toLowerCase()] || m[1]) : 'Charter'} ${m[2]}`;
}
function makeTerm(raw, phrase) {
  let f = fold(raw), prefix = false;
  if (!phrase && /\*$/.test(f) && f.replace(/[^a-z0-9]/g, '').length >= 3) { prefix = true; f = f.slice(0, -1); }
  f = f.replace(/\?/g, '\u0001');
  const words = f.split(/[^a-z0-9'\u0001]+/).filter(Boolean);
  if (!words.length) return null;
  let pat = words.map((w) => reEsc(w).replace(/\u0001/g, '[a-z0-9]')).join('[^a-z0-9]+');
  pat = '(?<![a-z0-9])' + pat + (prefix ? '[a-z0-9]*' : '(?![a-z0-9])');
  return { raw, phrase: phrase || words.length > 1, re: new RegExp(pat, 'g') };
}
export function parse(q) {
  const out = { clauses: [], nots: [], art: [], viol: [], nonviol: [], alleged: [], state: [], cases: [], judges: [], cites: [], themes: [], years: null, body: null, notes: [],
    nstate: [], ncases: [], njudges: [], ncites: [], nthemes: [] };
  const re = /(-)?(?:([a-z]+):)?(?:"([^"]*)"?|([^\s"]+))/gi;
  let m, orNext = false, notNext = false;
  while ((m = re.exec(q))) {
    if (!m[0].trim()) { re.lastIndex++; continue; }
    const neg = !!m[1], field = m[2] && m[2].toLowerCase(), phrase = m[3] !== undefined, val = phrase ? m[3] : m[4];
    if (!field && !phrase) {
      if (val === 'OR') { orNext = true; continue; }
      if (val === 'NOT') { notNext = true; continue; }
      if (val === 'AND') continue;
    }
    if (field) {
      const v = val.trim(), negf = neg || notNext; notNext = false; orNext = false;
      if (negf && !['state', 'case', 'judge', 'cites', 'theme'].includes(field)) { out.notes.push(`NOT and - work with state:, case:, judge:, cites: and theme: only; ${field}:${v} left out`); continue; }
      if (field === 'violation' || field === 'nonviolation' || field === 'article' || field === 'alleged') {
        const codes = v.split('+').map(artCode).filter(Boolean);
        if (codes.length) (field === 'violation' ? out.viol : field === 'nonviolation' ? out.nonviol : field === 'alleged' ? out.alleged : out.art).push(codes);
        continue;
      }
      if (field === 'state') {
        const s = canonSt(v), near = [...(C.STATES || [])].filter((x) => x.includes(s) || s.includes(x)).slice(0, 4);
        if (C.STATES && !C.STATES.has(s)) out.notes.push(`state:${v} matches no State${near.length ? ` (did you mean ${near.join(', ')}?)` : ''}`);
        (negf ? out.nstate : out.state).push(s); continue;
      }
      if (field === 'case') { (negf ? out.ncases : out.cases).push(fold(v)); continue; }
      if (field === 'judge') { (negf ? out.njudges : out.judges).push(fold(v)); continue; }
      if (field === 'cites') { (negf ? out.ncites : out.cites).push(fold(v)); continue; }
      if (field === 'theme') {
        const f = fold(v); if (!(C.THEMES || []).some(([n]) => fold(n).includes(f))) out.notes.push(`theme:${v} matches no theme`);
        (negf ? out.nthemes : out.themes).push(f); continue;
      }
      if (field === 'year') {
        const y = /^(\d{4})(?:\s*[-–]\s*(\d{4}))?$/.exec(v);
        if (!y) { out.notes.push(`year:${v} not understood, use year:2019 or year:2015-2020`); continue; }
        const a = +y[1], b = y[2] ? +y[2] : a; out.years = [Math.min(a, b), Math.max(a, b)]; continue;
      }
      if (field === 'body') {
        out.body = /^(acerwc|committee|comt|child)/i.test(v) ? 'Committee' : /^c(om|omm)/i.test(v) ? 'Commission' : /^c/i.test(v) ? 'Court' : null;
        if (!out.body) out.notes.push(`body:${v} not understood, use body:court, body:commission or body:acerwc`);
        continue;
      }
      out.notes.push(`${field}: is not an operator, left out`); continue;
    }
    const t = makeTerm(field ? `${field}:${val}` : val, phrase);
    if (!t) continue;
    if (neg || notNext) { out.nots.push(t); notNext = false; orNext = false; continue; }
    if (orNext && out.clauses.length) out.clauses[out.clauses.length - 1].push(t); else out.clauses.push([t]);
    orNext = false;
  }
  return out;
}

/* ---------- filters and search ---------- */
// F: { body, state, judge, theme, year_from, year_to, types[], article, finding: any|violation|no_violation, opinions, decisions, soft, co, resolutions: substantive|all|none, translations, lang }
export function docPass(d, F, P) {
  if (d.mt && !F.translations) return false;
  if (F.body && d.b !== F.body) return false;
  if (d.kind === 'opinion' ? !F.opinions : d.kind === 'soft' ? !F.soft : d.kind === 'co' ? !F.co : d.kind === 'res' ? F.resolutions === 'none' : !F.decisions) return false;
  if (d.kind === 'res' && d.t === 'Resolution (institutional)' && F.resolutions !== 'all') return false;
  if (F.types && F.types.length && !F.types.some((t) => fold(d.t).includes(fold(t)))) return false;
  if (F.lang && d.lang !== F.lang) return false;
  if (F.state && !d.cst.has(canonSt(F.state))) return false;
  if (F.judge && !d.fau.includes(fold(F.judge))) return false;
  if (F.theme && !d.fth.includes(fold(F.theme))) return false;
  if (F.year_from && (!d.y || d.y < F.year_from)) return false;
  if (F.year_to && (!d.y || d.y > F.year_to)) return false;
  const art = F.article ? artCode(F.article) : null;
  if (art) {
    if (F.finding === 'violation' ? !d.v.includes(art) : F.finding === 'no_violation' ? !d.nv.includes(art) : F.finding === 'alleged' ? !(d.al || []).includes(art) : !d.codes.has(art)) return false;
  } else if (F.finding === 'violation' && !d.v.length) return false; else if (F.finding === 'no_violation' && !d.nv.length) return false; else if (F.finding === 'alleged' && !(d.al || []).length) return false;
  if (P.body && d.b !== P.body) return false;
  if (P.years && (!d.y || d.y < P.years[0] || d.y > P.years[1])) return false;
  for (const s of P.state) if (!d.cst.has(s)) return false;
  for (const s of P.nstate) if (d.cst.has(s)) return false;
  for (const c of P.cases) if (!d.fnum.includes(c)) return false;
  for (const c of P.ncases) if (d.fnum.includes(c)) return false;
  for (const j of P.judges) if (!d.fau.includes(j)) return false;
  for (const j of P.njudges) if (d.fau.includes(j)) return false;
  for (const c of P.cites) if (!d.fct.includes(c)) return false;
  for (const c of P.ncites) if (d.fct.includes(c)) return false;
  for (const t of P.themes) if (!d.fth.includes(t)) return false;
  for (const t of P.nthemes) if (d.fth.includes(t)) return false;
  for (const g of P.viol) if (!g.every((c) => d.v.includes(c))) return false;
  for (const g of P.nonviol) if (!g.every((c) => d.nv.includes(c))) return false;
  for (const g of P.art) if (!g.every((c) => d.codes.has(c))) return false;
  for (const g of P.alleged) if (!g.every((c) => (d.al || []).includes(c))) return false;
  return true;
}
const countMatches = (re, s) => { re.lastIndex = 0; let n = 0; while (re.exec(s) && n < 6) n++; return n; };
const inNotes = (re, i) => (C.FNOTES[i] ? C.FNOTES[i].reduce((n, f) => n + countMatches(re, f), 0) : 0);
// matches of a clause in the text of a paragraph or, if it has none, in its footnotes, where a match counts half
const clauseCount = (cl, i) => { const sum = (n) => cl.reduce((c, t) => c + n(t.re) * (t.phrase ? 2 : 1), 0); return sum((re) => countMatches(re, C.FOLD[i])) || sum((re) => inNotes(re, i)) / 2; };
export const notesOf = (row) => [...new Map((row[5] || []).map(([, n, t]) => [n, t]))];  // [[n, note], ...], a note with two markers once
// the footnotes with the searched words that the text of the paragraph does not have
export function fnHits(i, P) {
  if (!C.FNOTES[i]) return [];
  const miss = P.clauses.filter((cl) => !cl.some((t) => countMatches(t.re, C.FOLD[i]))).flat();
  return notesOf(C.PARAS[i]).filter((_, k) => miss.some((t) => countMatches(t.re, C.FNOTES[i][k])));
}

export function search(query, F, sort) {
  const P = parse(query || '');
  const docs = C.DOCS.filter((d) => docPass(d, F, P));
  const text = P.clauses.length > 0 || P.nots.length > 0;
  if (!text) {
    const list = docs.slice(); if (sort === 'old') list.reverse(); else if (sort === 'cited') list.sort((a, b) => (b.ncb - a.ncb) || (a.i - b.i));
    return { mode: 'docs', docs: list, P };
  }
  const hits = [];
  for (const d of docs) {
    const from = F.operative_only ? (d.op >= 0 ? d.s + d.op : -1) : d.s;
    if (from < 0) continue;
    for (let i = from; i < d.s + (F.operative_only && d.oz || d.c); i++) {  // oz: a dissenting opinion follows the operative part
      const f = C.FOLD[i];
      let ok = true, score = 0;
      for (const t of P.nots) if (countMatches(t.re, f) || inNotes(t.re, i)) { ok = false; break; }
      if (!ok) continue;
      for (const cl of P.clauses) {
        const c = clauseCount(cl, i);
        if (!c) { ok = false; break; }
        score += Math.min(c, 6);
      }
      if (!ok) continue;
      if (!P.clauses.length) score = 1;
      hits.push({ i, d, score: score / (1 + Math.log(1 + f.length / 700)) });
    }
  }
  const byDoc = new Map();
  for (const h of hits) { if (!byDoc.has(h.d.i)) byDoc.set(h.d.i, { d: h.d, hits: [], best: 0 }); const g = byDoc.get(h.d.i); g.hits.push(h); g.best = Math.max(g.best, h.score); }
  const groups = [...byDoc.values()];
  const by = sort || 'rel';
  hits.sort((a, b) => by === 'rel' ? (b.score - a.score) || (a.d.i - b.d.i) || (a.i - b.i) : by === 'new' ? (a.d.i - b.d.i) || (a.i - b.i)
    : by === 'cited' ? (b.d.ncb - a.d.ncb) || (b.score - a.score) || (a.i - b.i) : (b.d.i - a.d.i) || (a.i - b.i));
  groups.forEach((g) => g.hits.sort((a, b) => by === 'rel' || by === 'cited' ? (b.score - a.score) || (a.i - b.i) : a.i - b.i));
  groups.sort((a, b) => by === 'rel' ? (b.best - a.best) || (b.hits.length - a.hits.length) || (a.d.i - b.d.i) : by === 'new' ? a.d.i - b.d.i
    : by === 'cited' ? (b.d.ncb - a.d.ncb) || (b.best - a.best) || (a.d.i - b.d.i) : b.d.i - a.d.i);
  return { mode: 'paras', hits, groups, P };
}

export function citation(d, row) {
  const num = d.num.replace('App. Nos.', 'App Nos').replace('App. No.', 'App No');
  const t0 = d.au || d.t, type = t0.charAt(0).toLowerCase() + t0.slice(1);  // a separate opinion: its kind and author
  const at = row ? (row[1] != null ? `, para ${row[1]}` : `, p ${row[2]}`) : '';
  const mt = d.mt ? ' (unofficial machine translation from the French)' : '';
  if (d.kind === 'soft') return `${BODY[d.b]}, ${d.name}${d.y ? ' (' + d.y + ')' : ''}${at}${mt}.`;  // general comment, guidelines
  if (d.kind === 'res') return `${BODY.Commission}, ${d.name}, ${d.num}${row && row[1] != null ? `, para ${row[1]}` : ''}.`;  // resolution
  if (d.kind === 'co') return `${BODY.Commission}, ${d.name}${d.sess || d.y ? ' (' + [d.sess, d.y].filter(Boolean).join(', ') + ')' : ''}${at}${mt}.`;  // concluding observations
  const par = d.kind === 'opinion' && d.dec && C.BY_ID[d.dec];
  if (d.b === 'Court' && par) return `${d.name}, ${num}, ${BODY.Court}, ${par.t.charAt(0).toLowerCase() + par.t.slice(1)}${par.d ? ' of ' + dtext(par) : ''}, ${type}${at}.`;
  if (d.b === 'Court') return `${d.name}, ${num}, ${BODY.Court}, ${type}${d.d ? ' of ' + dtext(d) : ''}${at}.`;
  return `${d.name}, ${num}, ${BODY[d.b]}, ${type}${d.y ? ' (' + d.y + ')' : ''}${at}${d.mt ? ' (unofficial machine translation from the French)' : ''}.`;
}

/* ---------- citation check (as on the website) ---------- */
const AU = ["Algeria", "Angola", "Benin", "Botswana", "Burkina Faso", "Burundi", "Cameroon", "Cabo Verde", "Cape Verde", "Central African Republic", "Chad", "Comoros", "Congo", "Democratic Republic of the Congo", "Democratic Republic of Congo", "DRC", "DR Congo", "Côte d'Ivoire", "Côte d’Ivoire", "Cote d'Ivoire", "Cote d’Ivoire", "Ivory Coast", "Djibouti", "Egypt", "Equatorial Guinea", "Eritrea", "Eswatini", "Swaziland", "Ethiopia", "Gabon", "Gambia", "Ghana", "Guinea", "Guinea-Bissau", "Kenya", "Lesotho", "Liberia", "Libya", "Madagascar", "Malawi", "Mali", "Mauritania", "Mauritius", "Morocco", "Mozambique", "Namibia", "Niger", "Nigeria", "Rwanda", "Sahrawi Arab Democratic Republic", "São Tomé and Príncipe", "Sao Tome and Principe", "Senegal", "Seychelles", "Sierra Leone", "Somalia", "South Africa", "South Sudan", "Sudan", "Tanzania", "Togo", "Tunisia", "Uganda", "Zambia", "Zimbabwe"];
const ST1 = "(?:[Tt]he\\s+)?(?:(?:United|Federal\\s+Democratic|Federal|Arab|Islamic|Democratic)\\s+)?(?:Republic\\s+of\\s+(?:[Tt]he\\s+)?|Kingdom\\s+of\\s+|State\\s+of\\s+)?(?:" + AU.slice().sort((a, b) => b.length - a.length).map(reEsc).join('|') + ")(?:\\s*\\(The\\))?";
const RESP = `${ST1}(?:\\s*,\\s*${ST1})*(?:\\s+(?:and|&)\\s+${ST1})?`;
const NTOK = "(?:\\p{Lu}[\\p{L}\\p{M}'’.\\-]*|\\(\\p{Lu}[\\p{L}\\p{M}'’.\\-]*\\)|and|of|for|on|behalf|the|de|des|du|la|le|et|&|al|el|ben|bin|au|aux|en|Others|others|peuples|libert[ée]s)";
// a French name goes on before 'l'Homme': 'Blaise Ilboudo and Mouvement Burkinabè des Droits de l'Homme et des Peuples'
const FR_ORG = /((?:\p{Lu}[\p{L}\p{M}'’.\-]*\s+)+(?:and|et|&)\s+(?:(?:the|le|la)\s+)?)?(?:Actions?|Association|Collectif|Comité|Commission|Fédération|Ligue|Mouvement|Movement|Organi[sz]ation|Rencontre|Réseau|Union)\s+(?:(?!Actions?|Association|Collectif|Comité|Commission|Fédération|Ligue|Mouvement|Movement|Organi[sz]ation|Rencontre|Réseau|Union)[\p{L}\p{M}\-]+\s+){0,7}[Dd]roits\s+[Dd]e\s+[Ll]['’]\s?$/u;
const CASE_RE = new RegExp(`((?:\\p{Lu}|(?<=[Dd]roits\\s+[Dd]e\\s+[Ll]['’]\\s?)h(?=omme))[\\p{L}\\p{M}'’.\\-]*(?:\\s+${NTOK})*?)\\s+v[s]?\\.?\\s+(${RESP})(?![\\p{L}])`, 'gu');
const COMM_RE = /\b(?:Communications?|Comms?\.|Comm\.)\s*(?:Nos?\.?\s*)?(\d{1,3}\s*\/\s*\d{2,4}(?:\s*(?:,|&|and|-|–)\s*\d{1,3}\s*\/\s*\d{2,4})*)/gi;
const COURT_RE = /\b(?:Applications?|Apps?\.?|Requêtes?)\s*(?:Nos?\.?|N[°o]s?\.?)?\s*(\d{3}\s*\/\s*\d{4}(?:\s*(?:,|&|and)\s*\d{3}\s*\/\s*\d{4})*)/gi;
const BARE_COURT = /(?<![\d/])(\d{3})\/((?:19|20)\d{2})(?![\d/])/g;
const REQ_RE = /\bRequests?\s*(?:for\s+(?:an\s+)?Advisory\s+Opinion\s*)?(?:Nos?\.?|N[°o]s?\.?)?\s*(\d{3})\s*\/\s*(\d{4})/gi;  // advisory opinions
const ACERWC_RE = /\bCommunications?\s*(?:Nos?\.?\s*)?(\d{1,4})\s*\/\s*Com\s*\/\s*\d{1,4}\s*\/\s*\d{4}/gi;  // 'Communication No. 0021/Com/003/2022'
const MON = 'January|February|March|April|May|June|July|August|September|October|November|December';
// a date, also as the Court writes it: '4/07/2019' (day/month/year)
const DATE = `(?<![\\d/])(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MON}),?\\s+(\\d{4})|(\\d{1,2})/(\\d{1,2})/(\\d{4}|\\d{2}))(?![\\d/])`, DATE_RE = new RegExp(DATE, 'i');
const isoDate = (m) => { const mo = m[5] ? +m[5] : MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()) + 1, y = m[3] || (m[6].length === 2 ? (+m[6] > 80 ? '19' : '20') + m[6] : m[6]); return mo < 13 ? `${y}-${String(mo).padStart(2, '0')}-${(m[1] || m[4]).padStart(2, '0')}` : null; };
// the date and the kind of decision after a number, before the name: 'Application No. 007/2013. Judgment of 4/07/2019 (Reparations), X v. Y'
const HEAD_RE = new RegExp(`^[\\s.,:)–-]*(?:Judge?ment|Ruling|Order|Decision)\\s+(?:(?:of|on|dated)\\s+)*${DATE}(?:,?\\s*(?:\\([^()]{1,60}\\)|(?:on|for)\\s+(?:the\\s+)?(?:provisional measures|preliminary objections?|merits|reparations?|admissibility|jurisdiction)))*`, 'i');
// a pinpoint, also a list or ranges: 'para 44', 'paras 44-46', 'paras 44, 52 and 60' (not '44, 13 March 2014')
const PIN_RE = new RegExp(`(?:\\bparas?\\.?|\\bparagraphs?|§§?)\\s*(\\d+(?:\\s*(?:-|–|to)\\s*\\d+)?(?:\\s*(?:,|and|&)\\s*\\d{1,3}(?![\\d/]|\\s*(?:${MON}))(?:\\s*(?:-|–|to)\\s*\\d{1,3})?)*)`, 'i');
function parsePins(u, s) {
  u.pins = []; u.pinNote = null;
  for (const part of (s || '').split(/\s*(?:,|and|&)\s*/)) {
    const r = /(\d+)(?:\s*(?:-|–|to)\s*(\d+))?/.exec(part); if (!r) continue;
    let a = +r[1], b = r[2] ? +r[2] : a;
    if (b < a) { u.pinNote = `the range ${a}–${b} runs backwards`; [a, b] = [b, a]; }
    for (let x = a; x <= b && u.pins.length < 40; x++) if (!u.pins.includes(x)) u.pins.push(x);
  }
}
const fmtPins = (p) => (p.length > 1 && p.every((x, k) => !k || x === p[k - 1] + 1) ? `${p[0]}–${p[p.length - 1]}` : p.join(', '));
const numName = (n, kind) => (n.startsWith('req:') ? `request for an advisory opinion ${n.slice(4)}` : n.startsWith('acerwc:') ? `ACERWC communication No. ${n.slice(7)}`
  : `${kind === 'court' || n.split('/')[1].length === 4 ? 'application' : 'communication'} ${n}`);
const SHORT_RE = /(\p{Lu}[\p{L}\p{M}'’-]+(?:\s+(?:and\s+Others|\p{Lu}[\p{L}\p{M}'’-]+))?)\s*(?:,\s*)?(?:cited\s+above|supra)/gu;
const LEAD = new Set('in see also cf cf. the compare as and but thus moreover however similarly following unlike under per since notably likewise indeed further furthermore although while when where whereas before after this that these those then here judgment case decision communication e.g. i.e. for by on at from with to there it its their our his her a an matter of'.split(' '));

function nameScore(citedApp, d) {
  const t = nameTokens(citedApp); if (!t.length || !d.appTok.length) return 0;
  // a word counts if it is in the name, or (6 letters or more) one is the start of the other ('Interights' = 'INTERIGHT')
  const set = new Set(d.appTok), near = (w) => w.length >= 6 && d.appTok.some((x) => x.length >= 6 && (x.startsWith(w) || w.startsWith(x)));
  return t.filter((w) => set.has(w) || near(w)).length / t.length;
}
// the State cited must be one of the decision's States, as a whole name ('South Sudan' is not 'South Africa', 'Kenya' not 'The Gambia')
const AU_RE = new RegExp(`(?<![a-z])(?:${[...new Set(AU.map(fold))].sort((a, b) => b.length - a.length).map(reEsc).join('|')})(?![a-z])`, 'g');
const statesIn = (s) => [...fold(s).matchAll(AU_RE)].map((m) => canonSt(m[0]));
function stateOk(citedResp, d) {
  const have = new Set([...d.st, d.name.split(' v ')[1] || ''].flatMap(statesIn));
  return statesIn(citedResp).some((s) => have.has(s));
}

// '(ACHPR 1995)', or else '(1995)' or '[1995]' close to the case; not the year of a law report's volume, '(2001) AHRLR 75', or of an activity report
const VOL_YEAR = /[(\[](?:19|20)\d{2}[)\]](?=\s*(?:AHRLR|RADH)\b)/g;
const BODY_YEAR = /\((?:ACHPR|ACmHPR|ACtHPR|AfCHPR|ACHR|CADHP|ACERWC),?\s*((?:19|20)\d{2})\)/;
function saidYear(tail) {
  const t = tail.replace(VOL_YEAR, ''), m = BODY_YEAR.exec(t) || /[(\[]((?:19|20)\d{2})[)\]]/.exec(t);
  return m && m.index < 60 && !/report|rapport/i.test(t.slice(0, m.index)) ? +m[1] : null;
}
function findCitations(text) {
  const anchors = [], numSpans = [];
  for (const m of text.matchAll(CASE_RE)) {
    const words = m[1].split(/\s+/); let cut = 0;
    words.forEach((w, k) => { if (k < words.length - 1 && /^\p{L}{4,}\.$/u.test(w) && !/^(?:Prof|Messrs|Assoc)\.$/.test(w)) cut = k + 1; });  // '... of the Charter. Gozbert Henerico v Tanzania'
    while (cut < words.length - 1 && LEAD.has(words[cut].toLowerCase().replace(/[(),]/g, ''))) cut++;
    let app = words.slice(cut).join(' '), start = m.index + m[0].indexOf(app);
    const org = /^homme\b/i.test(app) && FR_ORG.exec(text.slice(Math.max(0, start - 220, anchors.length && anchors[anchors.length - 1].end), start));
    if (org) { const pre = org[0].replace(/^\S+\s+/, (w) => (LEAD.has(w.trim().toLowerCase()) ? '' : w)); app = pre + app; start -= pre.length; }
    const t1 = nameTokens(app);
    if (t1.length === 1 && (GENERIC_NAME.has(t1[0]) || statesIn(app).length)) {  // 'Africa', 'Kenya' after 'in': the name goes on before it ('... Development in Africa v Angola')
      const mm = /((?:\p{Lu}[\p{L}\p{M}'’.\-]*)(?:\s+(?:\p{Lu}[\p{L}\p{M}'’.\-]*|and|of|for|on|the|de|des|du|la|le|et|&|\([^)]{1,60}\)))*\s+in)\s+$/u.exec(text.slice(Math.max(0, start - 160), start));
      if (mm) { app = mm[1] + ' ' + app; start -= mm[1].length + 1; }
    }
    anchors.push({ type: 'name', start, end: m.index + m[0].length, app, resp: m[2] });
  }
  const addNums = (m, type) => {
    const nums = [...m[1].matchAll(/(\d{1,3})\s*\/\s*(\d{2,4})/g)].map((x) => type === 'court' ? `${x[1]}/${x[2]}` : `${+x[1]}/${x[2].slice(-2)}`);
    anchors.push({ type, start: m.index, end: m.index + m[0].length, nums }); numSpans.push([m.index, m.index + m[0].length]);
  };
  for (const m of text.matchAll(COMM_RE)) addNums(m, 'comm');
  for (const m of text.matchAll(COURT_RE)) addNums(m, 'court');
  for (const m of text.matchAll(REQ_RE)) { anchors.push({ type: 'request', start: m.index, end: m.index + m[0].length, nums: [`req:${m[1]}/${m[2]}`] }); numSpans.push([m.index, m.index + m[0].length]); }
  for (const m of text.matchAll(ACERWC_RE)) { anchors.push({ type: 'acerwc', start: m.index, end: m.index + m[0].length, nums: [`acerwc:${+m[1]}`] }); numSpans.push([m.index, m.index + m[0].length]); }
  for (const m of text.matchAll(BARE_COURT)) if (!numSpans.some(([a, b]) => m.index >= a && m.index < b)) anchors.push({ type: 'court', start: m.index, end: m.index + m[0].length, nums: [`${m[1]}/${m[2]}`] });
  for (const m of text.matchAll(SHORT_RE)) anchors.push({ type: 'short', start: m.index, end: m.index + m[0].length, key: m[1] });
  anchors.sort((a, b) => a.start - b.start);
  const units = [];
  // the HEAD_RE part between a number that ends at 'end' and the name right after it, if there is one
  const headTo = (end, b) => { const h = b && b.type === 'name' && HEAD_RE.exec(text.slice(end, b.start)); return h && /^[\s,.:–-]*$/.test(text.slice(end + h[0].length, b.start)) ? h[0] : null; };
  for (const [k, a] of anchors.entries()) {
    const u = units[units.length - 1], head = u && u.nums.length && !u.app && headTo(u.end, a);
    if (head) { Object.assign(u, { app: a.app, resp: a.resp, end: a.end, head }); continue; }  // number, date, name: one citation
    if (u && !u.head && !(u.nums.length && HEAD_RE.test(text.slice(u.end, a.start))) && !(a.nums && headTo(a.end, anchors[k + 1])) && a.type !== 'name' && a.type !== 'short' && a.start - u.end < 90 && !/[;]|\.\s+\p{Lu}/u.test(text.slice(u.end, a.start + 1)) && (!u.kind || u.kind === a.type) && (u.nums.length === 0 || u.type !== 'name')) {
      u.nums.push(...a.nums); u.end = a.end; u.kind = u.kind || a.type; continue;
    }
    if (u && a.start < u.end) continue;
    units.push({ start: a.start, end: a.end, app: a.app || null, resp: a.resp || null, nums: a.nums ? [...a.nums] : [], kind: a.type === 'name' ? null : a.type, short: a.key || null });
  }
  units.forEach((u, k) => {
    const p = units[k - 1];  // the number right before the name: 'Communication 334/06 - X v Y'
    u.after = p && p.nums.length && !p.app && u.app && !u.nums.length && /^[\s\-–—:,(]{0,6}$/.test(text.slice(p.end, u.start)) ? p.nums : [];
    const nextStart = k + 1 < units.length ? units[k + 1].start : text.length;
    let tail = text.slice(u.end, Math.min(nextStart, u.end + 180));
    const head = u.head || (u.nums.length && HEAD_RE.exec(tail) || [''])[0], from = u.head ? 0 : head.length;  // the full stop before 'Judgment of' does not end the citation
    const stop = tail.slice(from).search(/;|\n|\)\s*[.;,]?\s*$|\.\s+(?=\p{Lu})/u); if (stop >= 0) tail = tail.slice(0, from + stop + 1);
    u.end2 = u.end + tail.length;
    const pin = PIN_RE.exec(tail);
    let last = from;
    for (const re of [PIN_RE, DATE_RE, BODY_YEAR,
      /\(\d{4}\)/, /\b(?:provisional measures|reparations?|merits|admissibility|jurisdiction|review|interpretation|(?:separate|dissenting) opinion)\b/i]) {
      const mm = re.exec(tail); if (mm && mm.index < 120) last = Math.max(last, mm.index + mm[0].length);
    }
    u.endShow = u.end + last;
    parsePins(u, pin && pin[1]);
    const dm = DATE_RE.exec(head) || DATE_RE.exec(tail);
    u.date = dm ? isoDate(dm) : null;
    u.said = u.date ? null : saidYear(tail);  // the year given as that of the decision; any other year only helps to choose
    const ym = /\((\d{4})\)|\b(?:19|20)\d{2}\b/.exec(tail.replace(/\d{3}\/\d{4}/g, '').replace(VOL_YEAR, '')); u.year = u.date ? +u.date.slice(0, 4) : u.said || (ym ? +(ym[1] || ym[0]) : null);
    const kindIn = (s) => (/(provisional measures)/i.exec(s) || /(reparations?)/i.exec(s) || /(merits)/i.exec(s) || /(admissibility|jurisdiction)/i.exec(s) || /(review|interpretation)/i.exec(s) || /(separate|dissenting) opinion/i.exec(s) || [])[1] || null;
    u.kw = kindIn(head) || kindIn(tail);
  });
  const quotes = [...text.matchAll(/[“"«]([^“”"«»]{12,800})[”"»]/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, q: m[1] }));
  for (const q of quotes) {
    let best = null;
    for (const u of units) { if (u.start >= q.end && u.start - q.end < 400) { best = u; break; } }
    if (!best) for (let k = units.length - 1; k >= 0; k--) { const u = units[k]; if (u.end2 <= q.start && q.start - u.end2 < 150) { best = u; break; } }
    if (best) (best.quotes = best.quotes || []).push(q.q);
  }
  return units;
}

const words = (s) => fold(s).split(/[^a-z0-9]+/).filter(Boolean);
function lcsLen(a, b) {
  const n = a.length, m = b.length; if (!n || !m) return 0;
  let prev = new Uint16Array(m + 1), cur = new Uint16Array(m + 1);
  for (let i = 1; i <= n; i++) { for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]); [prev, cur] = [cur, prev]; }
  return prev[m];
}
const pnum = (row) => (row[1] != null ? `para ${row[1]}` : `p. ${row[2]}`);
function quoteCheck(q, d, pins) {
  const frags = q.split(/\s*(?:\.\.\.|…|\[[^\]]*\])\s*/).map(words).filter((f) => f.length);
  if (!frags.length) return null;
  const qw = frags.flat();
  const rows = []; for (let i = d.s; i < d.s + d.c; i++) rows.push(i);
  // whole words, each fragment ('...') after the previous one
  const exactIn = (i) => { const w = ` ${words(C.PARAS[i][4]).join(' ')} `; let pos = 0; for (const f of frags) { const s = ` ${f.join(' ')} `, k = w.indexOf(s, pos); if (k < 0) return false; pos = k + s.length - 1; } return true; };
  const pinRows = pins.length ? rows.filter((i) => pins.includes(C.PARAS[i][1])) : [];
  if (pinRows.some(exactIn)) return { st: 'ok', msg: 'quotation matches the text word for word' };
  const any = rows.find(exactIn);
  if (any !== undefined) return { st: pins.length ? 'warn' : 'ok', msg: pins.length ? `the quotation is in ${pnum(C.PARAS[any])}, not in para ${fmtPins(pins)}` : `quotation matches ${pnum(C.PARAS[any])} word for word`, at: any };
  const bestIn = (list) => { let b = null; for (const i of list) { const pw = words(C.PARAS[i][4]); if (pw.length > 1500) continue; const sc = lcsLen(qw, pw) / qw.length; if (!b || sc > b.sc) b = { sc, i }; } return b; };
  let best = bestIn(pinRows.length ? pinRows : rows);
  if (pinRows.length && (!best || best.sc < 0.7)) best = bestIn(rows);  // a changed quotation cited with the wrong paragraph
  const elsewhere = best && pins.length && !pins.includes(C.PARAS[best.i][1]) ? `, and it is not in para ${fmtPins(pins)}` : '';
  if (best && best.sc >= 0.7) return { st: 'warn', msg: `the quotation differs from ${pnum(C.PARAS[best.i])} (${Math.round(best.sc * 100)}% of its words in order)${elsewhere}; the text there reads: "${C.PARAS[best.i][4].slice(0, 600)}${C.PARAS[best.i][4].length > 600 ? '…' : ''}"`, at: best.i };
  return { st: 'bad', msg: 'the quotation is not in this decision' };
}
const RANK = { bad: 5, warn: 4, amb: 3, out: 2, ok: 1 };
const GENERIC_NAME = new Set('africa african human rights right people peoples international national institute center development justice law legal society'.split(' '));
// the numbers of a case; '009/2011' and '011/2011' are one case, since an order bears both
const ownNos = (d) => d.num.match(/\d+\/[\d/Com]+/g) || [d.num];
const caseNos = (d) => ownNos(d).flatMap((n) => [n, ...(C.NUMIX[n] || []).flatMap((i) => ownNos(C.DOCS[i]))]);
const oneCase = (c) => c.every((d) => caseNos(d).some((n) => caseNos(c[0]).includes(n)));
function resolve(u, units, compareQuotes) {
  const msgs = []; let st = 'ok', cands = [];
  if (u.short) {
    const key = fold(u.short).split(' ')[0];
    const prev = units.filter((x) => x !== u && x.start < u.start && x.doc && (fold(x.app || '').includes(key) || fold(x.doc.name).includes(key))).pop();
    if (!prev) return { st: 'amb', msgs: [`"${u.short}, cited above" - no earlier full citation with this name in the text`], cands: [] };
    cands = [prev.doc]; msgs.push(`refers to the earlier citation of ${prev.doc.name}`);
  } else if (u.nums.length) {
    for (const n of u.nums) {
      const hit = C.NUMIX[n];
      if (hit) cands.push(...hit.map((i) => C.DOCS[i]));
      else if (C.KNOWN[n]) { const [nm, why] = C.KNOWN[n]; return { st: 'out', msgs: [`${n} (${nm}) exists, but ${why === 'nodecision' ? 'the Court has published no decision in it that is in this database' : 'its text is not in this database'}`], cands: [] }; }
      else return { st: 'bad', msgs: [`no ${numName(n, u.kind)} in the records of the Commission, the Court or the ACERWC`], cands: [] };
    }
    cands = [...new Set(cands)];
    if (u.app && cands.length && Math.max(...cands.map((d) => nameScore(u.app, d))) < 0.34) { st = 'warn'; msgs.push(`the name does not match the number: ${u.nums.map((x) => x.replace(/^(?:req|acerwc):/, '')).join(', ')} is ${cands[0].name}`); }
  } else if (u.app) {
    const none = { st: 'out', msgs: ['no decision of the Commission or the Court under this name here; it may be a decision of another body'], cands: [] };
    // not a name: one general word ('... in Africa v Ethiopia') or the respondent State itself ('... au Sénégal v Senegal')
    const tk = nameTokens(u.app), rs = statesIn(u.resp).flatMap((s) => s.split(' '));
    if (!tk.length || (tk.length === 1 && GENERIC_NAME.has(tk[0])) || tk.every((w) => rs.includes(w))) return none;
    // decisions and opinions whose applicant has most of the cited words; only the best-matching names (a long name that shares
    // 'Human Rights' is not 'Human Rights Council'), and among them those against every State cited
    const sc = new Map();
    for (const d of C.DOCS) if (!d.mt && (d.kind === 'decision' || d.kind === 'opinion')) { const s = nameScore(u.app, d); if (s >= 0.6 && stateOk(u.resp, d)) sc.set(d, s); }
    // by case: the cases whose best decision is (nearly) the best match, with all their decisions
    const best = new Map(); for (const [d, s] of sc) best.set(d.num || d.id, Math.max(best.get(d.num || d.id) || 0, s));
    const top = Math.max(0, ...best.values());
    cands = [...sc.keys()].filter((d) => best.get(d.num || d.id) >= top - 0.15);
    const byNo = [...sc.keys()].filter((d) => u.after.some((n) => caseNos(d).includes(n)));  // the case of the number, if the name fits it
    if (byNo.length) cands = byNo;
    const subst = cands.filter((d) => !/withdrawn|struck out/i.test(d.t)); if (subst.length) cands = subst;
    const cs = statesIn(u.resp), all = cands.filter((d) => { const h = new Set([...d.st, d.name.split(' v ')[1] || ''].flatMap(statesIn)); return cs.every((s) => h.has(s)); });
    if (all.length) cands = all;
    if (!cands.length) return none;
  }
  let c = cands.slice();
  const opinion = u.kw && /opinion/i.test(u.kw);
  const f1 = c.filter((d) => opinion ? d.kind === 'opinion' : d.kind === 'decision'); if (f1.length) c = f1;
  if (u.date) { const f = c.filter((d) => (d.d ? d.d === u.date : d.y === +u.date.slice(0, 4))); if (f.length) c = f; else if (c.length) { if (RANK[st] < RANK.warn) st = 'warn'; msgs.push(`no decision of ${u.date} in this case; the dates here are ${[...new Set(c.map((d) => d.d || d.y))].join(', ')}`); } }
  else if (u.year) { const f = c.filter((d) => d.y === u.year); if (f.length) c = f; else if (u.said && c.length) { if (RANK[st] < RANK.warn) st = 'warn'; msgs.push(`no decision of ${u.said} in this case; the dates here are ${[...new Set(c.map((d) => d.d || d.y))].join(', ')}`); } }
  if (u.kw && !opinion) { const f = c.filter((d) => fold(d.t).includes(fold(u.kw).replace(/s$/, ''))); if (f.length) c = f; }
  if (c.length > 1 && u.pins.length) { const f = c.filter((d) => { for (let i = d.s; i < d.s + d.c; i++) if (u.pins.includes(C.PARAS[i][1])) return true; return false; }); if (f.length) c = f; }
  if (c.length > 1 && u.quotes) { const f = c.filter((d) => { const r = quoteCheck(u.quotes[0], d, []); return r && r.st !== 'bad'; }); if (f.length) c = f; }
  // a name of several cases: the one that the text cites elsewhere by this name and its number
  if (!u.nums.length && !oneCase(c)) {
    const f = c.filter((d) => units.some((x) => x.app && [...x.nums, ...x.after].some((n) => caseNos(d).includes(n)) && nameScore(x.app, d) >= 0.6));
    if (f.length && oneCase(f)) { c = f; msgs.push(`several cases of this name; taken as ${f[0].num}, cited with its number in this text`); }
  }
  // one decision in several files (its language versions, a joint judgment kept under both numbers): the one whose name is cited, in English if there is one
  const rank = new Map(c.map((d) => [d, (u.app ? nameScore(u.app, d) : 0) + (d.lang === 'en' ? 0.01 : 0)]));
  c = c.filter((d, i) => !c.some((e, j) => j !== i && e.t === d.t && e.c === d.c && (e.d || e.y) === (d.d || d.y) && oneCase([d, e]) && (rank.get(e) - rank.get(d) || i - j) > 0));
  if (c.length > 1) { const merits = c.filter((d) => /merits/i.test(d.t)); if (merits.length === 1 && !u.kw && oneCase(c)) { c = merits; msgs.push('several decisions in this case; taken as the decision on the merits'); } }
  if (c.length > 1) return { st: 'amb', msgs: [`${c.length} decisions match; add the ${oneCase(c) ? '' : 'number, the '}date or the kind of decision`, ...msgs], cands: c };
  if (!c.length) return { st: 'bad', msgs: ['no decision matches'], cands: [] };
  const d = c[0]; u.doc = d;
  const out = { st, msgs, cands: c, doc: d };
  if (u.pinNote) { if (RANK[out.st] < RANK.warn) out.st = 'warn'; msgs.push(u.pinNote); }
  if (u.pins.length) {
    const ns = new Set(); for (let i = d.s; i < d.s + d.c; i++) if (C.PARAS[i][1] != null) ns.add(C.PARAS[i][1]);
    const missing = u.pins.filter((p) => !ns.has(p));
    if (d.un) msgs.push('this decision has no numbered paragraphs');
    else if (missing.length) { if (RANK[out.st] < RANK.warn) out.st = 'warn'; msgs.push(`para ${missing.join(', ')} does not exist: the decision has paragraphs 1–${Math.max(...ns)}`); }
    else msgs.push(`${u.pins.length > 1 ? 'paras' : 'para'} ${fmtPins(u.pins)} ${u.pins.length > 1 ? 'exist' : 'exists'}`);
  }
  if (u.quotes && compareQuotes) {
    out.qres = u.quotes.map((q) => quoteCheck(q, d, u.pins)).filter(Boolean);
    for (const r of out.qres) if (RANK[r.st] > RANK[out.st]) out.st = r.st;
  }
  return out;
}
export function checkText(text, compareQuotes = true) {
  const units = findCitations(text);
  return units.map((u) => ({ cited: text.slice(u.start, u.endShow).replace(/\s+/g, ' ').trim().replace(/[\s,;(]+$/, ''), u, r: resolve(u, units, compareQuotes) }));
}
