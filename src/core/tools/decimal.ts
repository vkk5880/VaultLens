/** Exact fixed-scale decimal arithmetic; never convert source money through Number. */
const MAX_DIGITS = 38;
export function minorUnits(text: string, scale: number): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > 18 || text.length > 60)
    throw new Error('INVALID_INPUT');
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
  if (!match) throw new Error('INVALID_INPUT');
  const whole = match[2]!, fraction = match[3] ?? '';
  if (fraction.length > scale || whole.length + scale > MAX_DIGITS) throw new Error('INVALID_INPUT');
  return BigInt((match[1] ?? '') + whole + fraction.padEnd(scale, '0'));
}
export function checkedDecimal(value: bigint): bigint {
  if (value >= 10n ** 38n || value <= -(10n ** 38n)) throw new Error('QUOTA');
  return value;
}
export function formatDecimal(value: bigint, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 18) throw new Error('INVALID_INPUT');
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
  return (negative ? '-' : '') + (scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits);
}
/** Signed rational round-half-even, including negative ties. */
export function divideHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('INVALID_INPUT');
  const sign = numerator < 0n ? -1n : 1n;
  const magnitude = numerator * sign, q = magnitude / denominator, r = magnitude % denominator;
  return sign * (q + (2n * r > denominator || (2n * r === denominator && q % 2n !== 0n) ? 1n : 0n));
}
export function exactAverage(sum: bigint, count: bigint, inputScale: number, outputScale: number): string {
  for (const scale of [inputScale, outputScale]) if (!Number.isInteger(scale) || scale < 0 || scale > 18)
    throw new Error('INVALID_INPUT');
  const difference = outputScale - inputScale;
  const result = difference >= 0 ? divideHalfEven(sum * 10n ** BigInt(difference), count)
    : divideHalfEven(sum, count * 10n ** BigInt(-difference));
  return formatDecimal(checkedDecimal(result), outputScale);
}
