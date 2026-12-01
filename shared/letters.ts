/**
 * Bytes as lower-case letters only (a-p, two per byte). Ciphertext sent to the server is
 * written this way so it can never contain a run of digits that looks like a phone,
 * card or Aadhaar number to the privacy firewall.
 */
export function bytesToLetters(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15));
  return out;
}

export function lettersToBytes(s: string): Uint8Array {
  if (s.length % 2 !== 0 || !/^[a-p]*$/.test(s)) throw new Error('not a valid letters encoding');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = ((s.charCodeAt(2 * i) - 97) << 4) | (s.charCodeAt(2 * i + 1) - 97);
  return out;
}
