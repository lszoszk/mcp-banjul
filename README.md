# mcp-banjul

Model Context Protocol server for **African Charter Researcher**
(https://lszoszk.github.io/african-charter-researcher/, until December 2026 Banjul Researcher): paragraph-level search over the decisions of the African
Commission on Human and Peoples' Rights and the judgments, rulings, orders, advisory opinions and separate opinions of the African
Court on Human and Peoples' Rights, the Commission's general comments and principles and guidelines (soft law) and its concluding observations on State reports and resolutions, and the decisions and general comments of the African Committee of Experts on the Rights and Welfare of the Child (ACERWC),
with each paragraph's case name, communication or application number, date and paragraph number, plus a citation
check.

The server loads the same data as the website (`docs.json` and the paragraph files published on GitHub Pages)
and runs the same search, so an assistant and the website return the same results. Every result is the
**verbatim** text of the decision, so answers stay citable to the paragraph.

## Tools

| Tool | Purpose |
|---|---|
| `banjul_search` | Paragraph-level full-text search (footnotes included): phrases, `OR`, `NOT` (also before `state:`, `case:`, `judge:`, `cites:`, `theme:`), `prefix*`, `violation:7`, `article:ICCPR-14`, `state:`, `case:`, `judge:`, `cites:`, `theme:`, `year:`, `body:`; sort by relevance, date or most cited; filters for body, State, theme, judge (separate opinions), years, kind of decision, article and finding, operative part only, separate opinions, general comments and guidelines, concluding observations, machine translations; queries of up to 500 characters and 20 words or phrases |
| `banjul_get_decision` | Metadata, extracted findings, separate opinions, the decisions, general comments and guidelines it cites, the decisions that cite it, and the verbatim paragraphs of one decision, general comment or guidelines (by paragraph range or the operative part) |
| `banjul_ask` | Search by meaning for a question in plain words (voyage-4-large vectors and a word search, reranked by Voyage rerank-3), with the results in sections by the kind and weight of the source: case law, separate opinions, general comments and guidelines, concluding observations, resolutions |
| `banjul_check` | Finds the citations of the Commission, the Court (also advisory requests) and the ACERWC in a text and checks the number, the name, the pinpointed paragraphs and the quotation |
| `banjul_facets` | Corpus size and the values the filters accept, including the themes, the most cited decisions, the general comments and guidelines (with how many decisions cite them) and the judges who wrote separate opinions |

## Hosted connector (nothing to install)

**https://150.254.115.204/banjul-mcp/mcp** – Streamable HTTP, no token.

- Claude (claude.ai / Desktop): Settings → Connectors → Add custom connector → paste the address.
- Claude Code: `claude mcp add --transport http african-charter https://150.254.115.204/banjul-mcp/mcp -s user`

## Run it yourself

```bash
npm install
node index.js          # stdio, for Claude Desktop or Claude Code
node http.js           # Streamable HTTP on 127.0.0.1:8015/mcp
npm test               # smoke test against the published data
```

`DATA_BASE` points to another copy of the published data; `REFRESH_HOURS` (default 6) sets how often it is reloaded.

## Notes

Scanned documents were read by OCR. The findings of violation are extracted from the operative parts of
the Court's judgments by rules, and read from the whole decision by a language model (with the paragraph
each rests on) for the decisions of the Commission and the ACERWC on the merits; Maputo Protocol findings
of the Commission come from the operative part. Read the paragraph and the PDF before relying on either.
The machine translations of French-only documents are unofficial and are left out unless
`include_translations` is set.

Licence: PolyForm Noncommercial 1.0.0. The documents are the work of the African Commission, the African
Court and the ACERWC; this project is not affiliated with or endorsed by any of these bodies.
