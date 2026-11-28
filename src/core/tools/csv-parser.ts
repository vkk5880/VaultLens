export const CSV_LIMITS = Object.freeze({ bytes: 15 * 1024 * 1024, rows: 100_000,
  columns: 256, cell: 1024 * 1024, batch: 1024 * 1024, decoded: 128 * 1024 * 1024 });
export type CsvCell = string | null;
export type CsvRow = Readonly<{ row: number; cells: readonly CsvCell[] }>;
export type CsvPreview = Readonly<{ header: readonly string[]; rows: readonly CsvRow[];
  rejected: readonly number[]; delimiter: ',' | ';' | '\t'; encoding: 'utf-8' }>;
export class CsvError extends Error {
  constructor(readonly code: 'INVALID_INPUT' | 'QUOTA', readonly row: number) { super(code); }
}

/** Incremental strict UTF-8 and RFC-style quoting. Empty unquoted fields are null. */
export function parseCsv(chunks: Iterable<Uint8Array>, delimiter: ',' | ';' | '\t' = ',',
  allowRaggedPreview = false): CsvPreview {
  if (![',', ';', '\t'].includes(delimiter)) throw new CsvError('INVALID_INPUT', 1);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  let field = '', state: 'start' | 'bare' | 'quoted' | 'closed' = 'start';
  let cells: CsvCell[] = [], bytes = 0, decoded = 0, rowBytes = 0, row = 1, pendingCR = false;
  let header: string[] | undefined;
  const rows: CsvRow[] = [], rejected: number[] = [];
  const invalid = () => { throw new CsvError('INVALID_INPUT', row); };
  const quota = () => { throw new CsvError('QUOTA', row); };
  const finishField = () => {
    const size = encoder.encode(field).byteLength;
    if (size > CSV_LIMITS.cell || cells.length >= CSV_LIMITS.columns) quota();
    rowBytes += size + 8;
    if (rowBytes > CSV_LIMITS.batch) quota();
    cells.push(state === 'start' ? null : field);
    field = ''; state = 'start';
  };
  const finishRow = () => {
    finishField();
    decoded += rowBytes + 32;
    if (decoded > CSV_LIMITS.decoded || row > CSV_LIMITS.rows + 1) quota();
    if (!header) header = cells.map(v => v ?? '');
    else if (cells.length !== header.length) {
      if (!allowRaggedPreview) invalid();
      rejected.push(row);
    } else rows.push(Object.freeze({ row, cells: Object.freeze(cells) }));
    row++; cells = []; rowBytes = 0;
  };
  const consume = (text: string) => {
    for (const ch of text) {
      if (pendingCR) { pendingCR = false; if (ch === '\n') continue; }
      if (ch === '\0') invalid();
      if (state === 'quoted') {
        if (ch === '"') state = 'closed'; else field += ch;
      } else if (state === 'closed' && ch === '"') {
        field += '"'; state = 'quoted';
      } else if (ch === delimiter) finishField();
      else if (ch === '\r' || ch === '\n') {
        finishRow(); pendingCR = ch === '\r';
      } else if (state === 'closed') invalid();
      else if (ch === '"') {
        if (state !== 'start') invalid();
        state = 'quoted';
      } else {
        if (ch === '\0') invalid();
        field += ch; state = 'bare';
      }
      if (field.length > CSV_LIMITS.cell) quota();
    }
  };
  try {
    for (const chunk of chunks) {
      if (!(chunk instanceof Uint8Array || (ArrayBuffer.isView(chunk) && Object.prototype.toString.call(chunk) === '[object Uint8Array]'))) invalid();
      bytes += chunk.byteLength;
      if (bytes > CSV_LIMITS.bytes) quota();
      consume(decoder.decode(chunk, { stream: true }));
    }
    consume(decoder.decode());
  } catch (e) { if (e instanceof CsvError) throw e; return invalid() as never; }
  const finalState=()=>state;
  if (finalState() === 'quoted') invalid();
  if (finalState() !== 'start' || cells.length) finishRow();
  const readHeader=()=>header;
  const parsedHeader=readHeader();
  if (!parsedHeader) throw new CsvError('INVALID_INPUT', 1);
  return Object.freeze({ header: Object.freeze(parsedHeader), rows: Object.freeze(rows),
    rejected: Object.freeze(rejected), delimiter, encoding: 'utf-8' });
}
