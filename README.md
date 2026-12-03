<img src="web/public/logo.svg" alt="DataShadow logo" width="64" align="left">

# DataShadow

**Live: <https://datashadow.sumanbiswas.in>**

A personal finance vault where **your sensitive data stays in the browser**. The
server only ever receives the least it needs, and a live Privacy Inspector shows
exactly what left and why.

Most web apps send user data to a server because that is how they were built, not
because the work needs it. DataShadow asks of every operation: does this need the
server at all? If not, it runs on your device. If it does, only a transformed,
minimal version leaves, and a firewall on the server checks that nothing
identifying slipped through.

The same app runs on two paths, so every claim is measured against a baseline:

- **naive**: sends raw records to the server, as most apps do. It exists to be measured, so it runs only on the built-in sample data and is switched off for any statement you import.
- **protected**: classifies fields locally, decides per operation where the work
  should run, and transforms data before it leaves.

## How an action is handled

```mermaid
flowchart LR
  subgraph Browser
    A[Action] --> S[Sensitivity engine<br/>validators · names · column profile]
    S --> P{Policy engine<br/>deterministic rules}
    P -->|LOCAL| L[Compute on device<br/>nothing sent]
    P -->|HYBRID| H[Mask text, send,<br/>restore exact values locally]
    P -->|REMOTE_DERIVED| D[Transform: generalise,<br/>encrypt, band]
    P -->|BLOCK| X[Refuse, say why]
    P -->|public data is small| G[Download it,<br/>compute locally]
  end
  H --> F
  D --> F
  subgraph Server
    F[Privacy firewall<br/>rejects identifier-shaped values] --> E[Derived endpoints]
    PUB[Public statistics]
  end
  G -.-> PUB
```

1. **Sensitivity engine.** Layers, most cautious result wins: checksum and
   pattern validators (Aadhaar, PAN, phone, UPI, cards, IFSC, email), a names
   list, a tiny on-device model that tags names and employers, and a column
   profile from the heading and the shape of the values.
2. **Policy engine.** A rule table, not a model, so every decision has a rule id
   and a reason. It classifies each operation as computable on the device or
   needing something only the server holds, honours the privacy level and
   connectivity, queues server-bound work while offline, spends a privacy budget,
   and fails closed.
3. **Transforms.** Generalised dates, PIN prefixes and amounts; placeholders for
   names and numbers that are restored on the device; clipped and noised totals;
   exact values encrypted for a recipient.
4. **Firewall.** Every request to a derived endpoint is scanned again on the
   server and refused with a 422 if it still contains an identifier. The firewall
   and the browser detector are tested against the same file of vectors.

## What it does

| Operation | Where it runs | Why |
|---|---|---|
| Spending insights, search, export | on the device | computable locally, so sending data would add risk and no benefit |
| Peer benchmark | on the device, from **downloaded** public statistics | the cohort data is aggregate and small (about 5 KB), so download beats upload |
| Monthly summary | hybrid | text is masked, the server writes the sentence around placeholders, exact amounts and names are restored here |
| Share with an accountant | derived | per-field Exact / Generalised / Withhold, a k-anonymity check, exact fields encrypted in the browser |
| Import statements | on the device | one or more CSVs read and classified in the browser, from a few rows to over a million, as a stream with a progress bar and a cancel button, nothing uploaded; a transaction that appears in two files is counted once, and later statements can be added to what is already there |

**Sharing.** Exact fields are encrypted with a fresh key. The server stores
ciphertext it cannot open, and the key lives only in the link's `#` fragment,
which browsers never send. Before anything goes, the app counts how many people in
a public reference sample match the generalised details and holds the share back
if too few do, offering to widen the income band, shorten the PIN prefix or use a
birth decade.

**What a share carries.** Each month's spending and receipts as bands that widen with the amount (so ₹15 crore a month reads `10Cr-25Cr`, not a single top band). The sender picks how many of the latest months go: 3, 6, 12, 36 or all, with 12 as the starting point. The real figures can go too, if the sender chooses Exact for transactions: they travel only inside the encrypted part, so the server holds nothing it can read and only the link opens it.

**Ending a share.** The sender chooses how long the link works. The server deletes the encrypted
copy when that time is up, and the sender can end it sooner with "Stop sharing now". Only the
secret returned when the share was made can delete it, and the server keeps only its hash.

**Offline.** Local operations keep working. Server-bound work waits in a queue and
runs on reconnect.

## Measured results

All on synthetic data. Every number the app shows comes from a committed result
file; see [eval/README.md](eval/README.md) for the method and the limits.

| | Naive | Protected |
|---|---|---|
| Raw sensitive bytes sent (browser test, 6 operations) | 10,570 | **0** |
| Bytes uploaded | 289,991 | **428** |

Linkage attack on what a provider's server would receive (2,000 people, random
guessing is 0.05%):

| Design | Top-1 re-identification |
|---|---|
| every record, id field kept | 100% |
| id field dropped | 98.7% |
| plus identifiers masked in text | 70.0% |
| plus dates and amounts generalised | 1.2% |

Dropping the obvious id fields is not enough, and masking identifiers is not
enough. Generalising amounts is what breaks the salary fingerprint.

At scale: a synthetic statement of 1,063,419 transactions (107.7 MB) is read in this browser in
about 20 to 30 s as a stream, with the page never unresponsive for more than about 50 ms, saved to the device, restored after a
reload in about 3 to 4 s, and searched, exported and summarised in under two seconds each. Against the generator's own
labels the rules find UPI IDs (precision 1.000, recall 0.990), mobile numbers (0.994 / 0.997), PANs, Aadhaar and cards
with every one of them above 0.98 recall; people the model has never seen are found with precision 0.82 and recall 0.89
(the names list alone finds about 2%). See [eval/README.md](eval/README.md).

With the connection switched off, the protected build finishes 4 of 6 operations
straight away and 2 more (benchmark, share) when the connection returns; the naive
build finishes 0 of 6. On a throttled 400 kbps link both finish all six. Details and
the method are in [eval/README.md](eval/README.md) and `eval/results/resilience.json`.

Noise cannot make an uploaded spending vector both private and useful: at an
epsilon where the percentile answer is off by 6 points, an attacker who knows your
pattern re-links 91% of people. So the benchmark downloads public statistics
instead of uploading anything.

## Limitations

- All data is synthetic. The generator writes a person's own phone into bill
  narrations and their own PAN into KYC narrations, which drives the naive results.
- Names and employers are found by a small on-device model (115k parameters, 157 KB,
  int8) plus word-level rules that drop ordinary banking words, places and brands.
  On 69 realistic narrations from several banks that it was never tuned against, it
  finds 9 of 12 people (the names list finds 1) and 6 of 6 employers, but about one
  in three of the names it flags is wrong, and 3 of 69 ordinary lines still trigger
  something. The network alone is not usable: it left only 13 of those 69 ordinary
  lines quiet. It misses names unlike its training data, and employers are only
  reported on salary lines. Numbers for every test set are in `eval/results/names.json`.
- The k-anonymity check uses a synthetic reference sample. In production it would
  be census-style aggregate counts.
- A very large file (over 2 MB) gets the on-device model only on its 1,000 most recent rows that could hold a name, because those are the ones a summary can send and the model costs about 11 ms a row. Older rows are labelled by the rules and the names list, so a name the list does not know in an old row is not labelled. Files over 400 MB or 2,000,000 transactions are refused with a message. Saving a very large vault needs storage space; a private window may not allow it, and the page says so.
- Shared reports are held in server memory only, for the time the sender picks (1 hour, 24 hours or 7 days), and are lost if the server restarts. There is no database yet.
- Residual contextual leakage cannot be ruled out.

## Run it

```sh
cp .env.example .env
docker compose up -d --build      # or: podman compose up -d --build
```

Open <http://localhost:8081>. The web container serves the app and proxies `/v1/`
to the API, so the browser talks to one origin under a strict
Content-Security-Policy. Every container drops all capabilities, runs as a
non-root user and has a read-only filesystem.

For development:

```sh
(cd server && go run .)             # API on :8080
(cd web && npm ci && npm run dev)   # app on :5173
```

Use **Import** then **Use the sample statement** to see detection on a realistic
bank export, or choose your own CSV.

## Tests

```sh
(cd server && go test ./...)
(cd web && npm test && npm run typecheck:tests && npx playwright test)
(cd data && python3 -m unittest discover -s tests)
node eval/ladder.ts && node eval/curve.ts
```

The browser tests drive the real app and capture every outbound request. They check
that protected mode sends none of the known sensitive values, that the server's own
view of a request holds nothing readable, that offline work waits and then runs,
and that the browser and the server compute identical percentiles from the same
data.

## Layout

| Folder | What it is |
|---|---|
| `web/` | React + Vite + TypeScript app, and the browser tests |
| `server/` | Go API: firewall, derived endpoints, public statistics, encrypted share relay |
| `shared/` | Field catalog, operation registry, policy engine, detectors, transforms, leak scanner |
| `data/` | Seeded synthetic data and sample statement generators (Python, standard library only) |
| `eval/` | Evaluation scripts and committed results |

## Deploy

The web app is static and the API is a single static binary, so they live on
different hosts.

**Web (Cloudflare static assets)**

```sh
cd web
VITE_API_BASE=https://your-api-host npm run build:pages   # must be https
rm dist/_redirects                                        # only Cloudflare Pages uses it
npx wrangler deploy                                       # with the config below
```

```jsonc
// wrangler.jsonc
{
  "name": "datashadow",
  "compatibility_date": "2026-11-29",
  "assets": { "directory": "./dist", "not_found_handling": "single-page-application" }
}
```

`build:pages` writes `_headers` with a Content-Security-Policy that lets the page
connect to itself and to that API origin only. `_redirects` is written for
Cloudflare Pages, which needs it for the single-page fallback.

**API (any small VM)**

```sh
cd server
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o datashadow-server .
```

Run it under systemd with `ALLOW_ORIGIN` set to the web app's https origin. Each network address is limited to 240 calls a minute (bursts of 120) and 30 new shares an hour, with at most 20 live shares at once; `RATE_PER_MIN`, `RATE_BURST` and `SHARES_PER_HOUR` change the first three. Behind a tunnel on the same machine the real address is read from `CF-Connecting-IP`, and that header is believed only for connections from the machine itself. The
server speaks plain HTTP and embeds its public data files, so a `t4g.micro` is
plenty. Expose it through an outbound-only tunnel such as Cloudflare Tunnel, which
adds TLS and leaves no inbound port open. The container route (`compose.yaml` with
`compose.dev.yaml`) works the same way on any host that runs containers.
