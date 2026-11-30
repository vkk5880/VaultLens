// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseCsv } from '@web/core/tools/csv-parser';
import {
  MAX_CSV_CLIP_UTF8_BYTES,
  measureUtf8Bytes,
} from '../../src/contracts/clip-payload';
import {
  discoverPageTables,
  extractTableAsCsv,
  neutralizeFormulaCell,
} from '../../src/content/table-extractor';

function createTableDocument(html: string, url = 'https://finance.example.com/q4?token=secret'): Document {
  const doc = document.implementation.createHTMLDocument('Quarterly Financial Report');
  doc.documentElement.innerHTML = html;
  Object.defineProperty(doc, 'URL', {
    value: url,
    configurable: true,
  });
  return doc;
}

describe('EXT03.02 webpage HTML table to formula-safe CSV extractor', () => {
  it('discovers visible data tables, ignores layout/hidden/tiny tables, and ranks by data richness and title', () => {
    const doc = createTableDocument(`
      <body>
        <table role="presentation">
          <tr><td>Layout Left</td><td>Layout Right</td></tr>
          <tr><td>Nav A</td><td>Nav B</td></tr>
        </table>
        <table hidden>
          <tr><th>Secret</th><th>Val</th></tr>
          <tr><td>A</td><td>1</td></tr>
        </table>
        <table aria-hidden="true">
          <tr><th>HiddenAria</th><th>Val</th></tr>
          <tr><td>B</td><td>2</td></tr>
        </table>
        <table>
          <tr><th>OnlyOneRow</th><th>Col2</th></tr>
        </table>
        <table id="small">
          <tr><th>K</th><th>V</th></tr>
          <tr><td>x</td><td>1</td></tr>
        </table>
        <h3>Monthly Revenue Breakdown</h3>
        <table id="primary">
          <caption>Q4 Revenue by Region</caption>
          <thead>
            <tr><th>Region</th><th>Revenue</th><th>Growth</th></tr>
          </thead>
          <tbody>
            <tr><td>North America</td><td>$1,250.50</td><td>12.4</td></tr>
            <tr><td>Europe</td><td>$980.00</td><td>-3.25</td></tr>
            <tr><td>APAC</td><td>$740.25</td><td>8.1</td></tr>
          </tbody>
        </table>
      </body>
    `);

    const beforeHtml = doc.body.innerHTML;
    const summaries = discoverPageTables(doc);

    expect(doc.body.innerHTML).toBe(beforeHtml);
    expect(summaries).toHaveLength(2);
    expect(summaries[0]?.tableIndex).toBe(0);
    expect(summaries[0]?.title).toBe('Q4 Revenue by Region');
    expect(summaries[0]?.columnCount).toBe(3);
    expect(summaries[0]?.rowCount).toBe(3);
    expect(summaries[0]?.headers).toEqual(['Region', 'Revenue', 'Growth']);
    expect(summaries[1]?.tableIndex).toBe(1);
    expect(summaries[1]?.columnCount).toBe(2);
    expect(summaries[1]?.rowCount).toBe(1);
  });

  it('expands colspan and rowspan grids deterministically and deduplicates blank/repeated headers', () => {
    const doc = createTableDocument(`
      <body>
        <table>
          <thead>
            <tr>
              <th>Region</th>
              <th></th>
              <th>Metric</th>
              <th>Metric</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td rowspan="2">North</td>
              <td>Q1</td>
              <td colspan="2">100</td>
            </tr>
            <tr>
              <td>Q2</td>
              <td>200</td>
              <td>250</td>
            </tr>
          </tbody>
        </table>
      </body>
    `);

    const result = extractTableAsCsv(doc, 'https://example.com/metrics', 0);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.payload.kind).toBe('table-csv');
    expect(result.payload.intent).toBe('analyze-csv');
    expect(result.payload.columnCount).toBe(4);
    expect(result.payload.rowCount).toBe(2);

    const parsed = parseCsv([new TextEncoder().encode(result.payload.content)], ',', false);
    expect(parsed.header).toEqual(['Region', 'col_2', 'Metric', 'Metric_2']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.cells).toEqual(['North', 'Q1', '100', '100']);
    expect(parsed.rows[1]?.cells).toEqual(['North', 'Q2', '200', '250']);
  });

  it('neutralizes formula injection while preserving genuine signed negative numbers and stripping sensitive inputs', () => {
    expect(neutralizeFormulaCell('=HYPERLINK("https://evil.com","Click")')).toBe(
      '\'=HYPERLINK("https://evil.com","Click")',
    );
    expect(neutralizeFormulaCell('  +cmd|"/C calc"!A0')).toBe('\'  +cmd|"/C calc"!A0');
    expect(neutralizeFormulaCell('-2+3+cmd|"/C calc"!A0')).toBe('\'-2+3+cmd|"/C calc"!A0');
    expect(neutralizeFormulaCell('@SUM(1+1)*cmd')).toBe('\'@SUM(1+1)*cmd');
    expect(neutralizeFormulaCell('\t=1+1')).toBe('\'\t=1+1');
    expect(neutralizeFormulaCell('\r=1+1')).toBe('\'\r=1+1');
    expect(neutralizeFormulaCell('\u200B=CMD()')).toBe('\'=CMD()');
    expect(neutralizeFormulaCell('\u0001+1+1')).toBe('\'+1+1');
    expect(neutralizeFormulaCell(' \t=1+1')).toBe('\' \t=1+1');
    expect(neutralizeFormulaCell('-42.50')).toBe('-42.50');
    expect(neutralizeFormulaCell('-125.40')).toBe('-125.40');
    expect(neutralizeFormulaCell('-0.5')).toBe('-0.5');

    const doc = createTableDocument(`
      <body>
        <table>
          <thead>
            <tr><th>Account</th><th>-1</th><th>-1</th><th>Notes</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>Ops <input type="password" value="secret-pw" /></td>
              <td>-125.40</td>
              <td>=HYPERLINK("http://bad","x")</td>
              <td>+cmd|calc</td>
            </tr>
            <tr>
              <td>R&amp;D</td>
              <td>-$0.50</td>
              <td>-2+3+cmd</td>
              <td>@SUM(A1:A2)</td>
            </tr>
          </tbody>
        </table>
      </body>
    `);

    const result = extractTableAsCsv(doc, 'https://finance.example.com/ledger?api_key=leak');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.payload.sourceUrl).toBe('https://finance.example.com/ledger');
    expect(result.payload.content).not.toContain('secret-pw');

    const parsed = parseCsv([new TextEncoder().encode(result.payload.content)], ',', false);
    expect(parsed.header).toEqual(['Account', '-1', '\'-1_2', 'Notes']);
    expect(parsed.rows[0]?.cells).toEqual([
      'Ops',
      '-125.40',
      '\'=HYPERLINK("http://bad","x")',
      '\'+cmd|calc',
    ]);
    expect(parsed.rows[1]?.cells).toEqual([
      'R&D',
      '-0.50',
      '\'-2+3+cmd',
      '\'@SUM(A1:A2)',
    ]);
  });

  it('rejects non-http(s) URLs and handles missing tables cleanly', () => {
    const doc = createTableDocument(`
      <body>
        <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
      </body>
    `);

    expect(extractTableAsCsv(doc, 'chrome://settings')).toEqual({
      ok: false,
      errorCode: 'RESTRICTED_ORIGIN',
    });

    expect(extractTableAsCsv(doc, 'https://example.com/ok', 5)).toEqual({
      ok: false,
      errorCode: 'TABLE_NOT_FOUND',
    });
  });

  it('enforces the 2 MB UTF-8 byte cap by dropping trailing rows while keeping valid parseable CSV', () => {
    const wideCell = 'A'.repeat(2_000);
    const rowCount = 1_150;
    const rowsHtml = Array.from(
      { length: rowCount },
      (_, idx) => `<tr><td>row_${idx}</td><td>${wideCell}</td></tr>`,
    ).join('');
    const doc = createTableDocument(`
      <body>
        <table>
          <thead><tr><th>id</th><th>payload</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </body>
    `);

    const result = extractTableAsCsv(doc, 'https://example.com/big-table');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const bytes = measureUtf8Bytes(result.payload.content);
    expect(bytes).toBeLessThanOrEqual(MAX_CSV_CLIP_UTF8_BYTES);
    expect(result.payload.rowCount).toBeLessThan(rowCount);
    expect(result.payload.rowCount).toBeGreaterThan(500);

    const parsed = parseCsv([new TextEncoder().encode(result.payload.content)], ',', false);
    expect(parsed.rows.length).toBe(result.payload.rowCount);
  });
});
