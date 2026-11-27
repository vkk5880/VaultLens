// Synthetic values only. Never put private user content into this fixture.
export const privateCanaries = [
  'VL9_PRIVATE_TEXT_42F6F702',
  'VL9_PRIVATE_FILENAME_C44B1A91',
  'VL9_PRIVATE_ID_6F50967B',
] as const;

export function containsPrivateCanary(value: string): boolean {
  const has = (text: string) => privateCanaries.some(canary => text.includes(canary));
  if (has(value)) return true;
  let decoded = value;
  try { decoded = decodeURIComponent(value); } catch { /* malformed percent encoding */ }
  if (has(decoded)) return true;
  // Inspect bounded encoded fields without retaining decoded content.
  for (const match of decoded.matchAll(/[A-Za-z0-9+/_-]{20,}={0,2}/g)) {
    const encoded = match[0];
    if (encoded.length > 1_500_000) throw new Error('Canary field exceeds capture budget');
    if (has(Buffer.from(encoded, 'base64').toString('utf8'))) return true;
  }
  return false;
}
