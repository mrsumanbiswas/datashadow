// Writes dist/_headers and dist/_redirects for static hosting (Cloudflare Pages).
//
//   VITE_API_BASE=https://api.example.com npm run build:pages
//
// The Content-Security-Policy lets the page connect to itself and to the API
// origin, and nowhere else. The API origin comes from the build environment, so no
// domain is hard-coded in the repository.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function apiOriginOf(base) {
  if (!base) return '';
  const url = new URL(base);
  if (url.protocol !== 'https:') throw new Error(`VITE_API_BASE must be an https URL, got ${base}`);
  return url.origin;
}

export function buildHeaders(apiOrigin) {
  const connect = ["'self'", apiOrigin].filter(Boolean).join(' ');
  const csp = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "font-src 'self'", `connect-src ${connect}`, "object-src 'none'", "base-uri 'none'",
    "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
  return `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Content-Security-Policy: ${csp}

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
}

const REDIRECTS = '/* /index.html 200\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const origin = apiOriginOf(process.env.VITE_API_BASE);
  mkdirSync(dist, { recursive: true });
  writeFileSync(dist + '_headers', buildHeaders(origin));
  writeFileSync(dist + '_redirects', REDIRECTS);
  console.log(`wrote dist/_headers and dist/_redirects (connect-src: 'self'${origin ? ' ' + origin : ''})`);
}
