import { describe, expect, it } from 'vitest';
import { minorUnits, formatDecimal, exactAverage, checkedDecimal } from '../../src/core/tools/decimal';
describe('exact decimals', () => {
  it('sums beyond safe integer and preserves scale', () => {
    expect(formatDecimal(minorUnits('9007199254740993.10',2)+minorUnits('0.20',2),2)).toBe('9007199254740993.30');
  });
  it('rounds positive and negative halfway to even', () => {
    expect(exactAverage(1n,3n,0,4)).toBe('0.3333');
    expect(exactAverage(-5n,2n,0,0)).toBe('-2');
    expect(exactAverage(-7n,2n,0,0)).toBe('-4');
  });
  it('rejects ambiguous or overflowing numbers', () => {
    for(const value of ['NaN','Infinity','1e4','01','1,00','1.001']) expect(()=>minorUnits(value,2)).toThrow();
    expect(()=>checkedDecimal(10n**38n)).toThrow('QUOTA');
  });
});
