#!/usr/bin/env node
/** Smoke test: load the published data and call each tool once through an in-memory MCP client. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from './src/server.js';

const [ct, st] = InMemoryTransport.createLinkedPair();
const server = buildServer();
await server.connect(st);
const client = new Client({ name: 'smoke', version: '1' });
await client.connect(ct);

const calls = [
  ['banjul_facets', {}],
  ['banjul_search', { query: '"free legal assistance" violation:7', limit: 2 }],
  ['banjul_search', { query: '', body: 'Commission', article: '14', finding: 'violation', limit: 2 }],
  ['banjul_get_decision', { doc_id: 'AfCHPR-D604', operative_only: true }],
  ['banjul_get_decision', { doc_id: 'AfCHPR-D72', to_para: 1 }],
  ['banjul_search', { query: 'judge:"Ben Achour" reasonable time', limit: 1 }],
  ['banjul_search', { query: 'torture type:merits', judge: 'Ouguergouz', limit: 1 }],
  ['banjul_search', { query: 'cites:"Luanda Guidelines" pre-trial detention', include_soft_law: false, limit: 1 }],
  ['banjul_search', { query: '"right to redress"', type: ['general comment'], limit: 1 }],
  ['banjul_get_decision', { doc_id: 'ACHPR-SL-z487fl99dgm', to_para: 2 }],
  ['banjul_search', { query: 'theme:"death penalty" mandatory', limit: 1 }],
  ['banjul_search', { query: '"female genital mutilation"', state: 'Egypt', type: ['concluding'], limit: 1 }],
  ['banjul_search', { query: 'talibes', body: 'Committee', limit: 1 }],
  ['banjul_search', { query: 'serac "external economic powers"', limit: 1 }],   // SERAC is only in the footnotes of the paragraph
  ['banjul_search', { query: '"recourse and fair trial"', type: ['resolution'], limit: 1 }],
  ['banjul_search', { query: '', theme: 'indigenous', body: 'Commission', limit: 2 }],
  ['banjul_check', { text: 'The Commission held that all rights "generate at least four levels of duties for a State that undertakes to adhere to a rights regime" (SERAC v Nigeria, Communication 155/96, para 44). See also Kenyan Citizens Forum v Kenya, Communication 999/19.' }],
  // the date after the number decides which judgment of the case is meant, and the name after the date is the same citation
  ['banjul_check', { text: 'Application No. 007/2013. Judgment of 4/07/2019 (Reparations), Mohamed Abubakari v. United Republic of Tanzania, § 21.' }, /^1 citations: 1 ok[^]*judgment \(reparations\) of 4 July 2019/],
  ['banjul_check', { text: 'Application No. 006/2013. Judgment of 04/06/19 (Reparations), Wilfred Onyango Nganyi and Others v. Tanzania.' }, /no decision of 2019-06-04 in this case/],
  // the year given for the decision: a wrong one is flagged; the year of a law report's volume is not one
  ['banjul_check', { text: 'SERAC v Nigeria (2007), para 44.' }, /^1 citations: 0 ok, 1 to check[^]*no decision of 2007 in this case; the dates here are 2001/],
  ['banjul_check', { text: 'Media Rights Agenda v Nigeria (2000) AHRLR 200 (ACHPR 1998), para 54.' }, /^1 citations: 1 ok[^]*\(1998\)/],
  ['banjul_check', { text: 'SERAC v Nigeria, 27 October 2001, para 44.' }, /^1 citations: 1 ok/],  // only the year of this decision is kept here
  // a case cited by another name than the one kept here, and a name of several cases
  ['banjul_check', { text: "In Blaise Ilboudo and Mouvement Burkinabè des Droits de l'Homme et des Peuples v. Burkina Faso (merits) (2014) 1 AfCLR 219, § 68." }, /^1 citations: 1 ok[^]*013\/2011/],
  ['banjul_check', { text: 'Socio-Economic Rights and Accountability Project v Nigeria (2010), para 60.' }, /^1 citations: 1 ok[^]*338\/07/],
  ['banjul_check', { text: 'Mulindahabi v Rwanda, § 20.' }, /add the number, the date or the kind of decision/],
];
let failed = 0;
for (const [name, args, want] of calls) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  const bad = r.isError || (want && !want.test(text));
  if (bad) failed++;
  console.log(`=== ${name} ${bad ? 'ERROR' : 'ok'}\n${text.slice(0, 700)}\n`);
}
await client.close();
process.exit(failed ? 1 : 0);
