const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 142860 -> ₹1,42,860 */
export function rupees(n: number): string {
  return `₹${inr.format(Math.round(n))}`;
}

/** Signed amount with paise: -2400 -> −₹2,400.00 */
export function signedRupees(n: number): string {
  return `${n < 0 ? '−' : '+'}₹${inr2.format(Math.abs(n))}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-11' -> 'Nov' */
export function monthShort(ym: string): string {
  return MONTHS[Number(ym.slice(5, 7)) - 1] ?? ym;
}

/** '2026-11' -> 'November 2026' */
export function monthLong(ym: string): string {
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${names[Number(ym.slice(5, 7)) - 1] ?? ym} ${ym.slice(0, 4)}`;
}

/** '2026-11-02' -> '02 Nov' */
export function dayMonth(date: string): string {
  return `${date.slice(8, 10)} ${monthShort(date.slice(0, 7))}`;
}

export function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}
