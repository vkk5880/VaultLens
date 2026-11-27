import { describe, expect, it } from 'vitest';
import { parseCsv } from '../../src/core/tools/csv-parser';
const encode = (s: string) => new TextEncoder().encode(s);
describe('bounded CSV parser', () => {
  it('handles split UTF-8/BOM, quoted multiline, escaped quotes and null versus empty', () => {
    const bytes = encode('\uFEFFid,value,extra\r\n001,"é\n""x""",\r\n002,"",""');
    const parsed = parseCsv(Array.from(bytes, b => Uint8Array.of(b)));
    expect(parsed.header).toEqual(['id','value','extra']);
    expect(parsed.rows.map(r=>r.cells)).toEqual([['001','é\n"x"',null],['002','','']]);
  });
  it('rejects malformed and ragged rows unless explicit preview is requested', () => {
    expect(()=>parseCsv([encode('a,b\n1')])).toThrow('INVALID_INPUT');
    expect(parseCsv([encode('a,b\n1\n2,3')], ',', true).rejected).toEqual([2]);
    expect(()=>parseCsv([encode('a\n"x')])).toThrow('INVALID_INPUT');
    expect(()=>parseCsv([Uint8Array.of(0xff)])).toThrow('INVALID_INPUT');
  });
  it('preserves blank/duplicate header and long identifier text', () => {
    expect(parseCsv([encode(',,id,id\n0,1,0001,99999999999999999999')]).rows[0]?.cells)
      .toEqual(['0','1','0001','99999999999999999999']);
  });
  it('rejects oversized cells and too many columns', () => {
    expect(()=>parseCsv([encode('a\n'+'x'.repeat(1024*1024+1))])).toThrow('QUOTA');
    expect(()=>parseCsv([encode(Array(257).fill('x').join(','))])).toThrow('QUOTA');
  });
});
