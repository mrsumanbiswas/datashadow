# DataShadow

A browser-first personal finance vault where sensitive data is handled on your
device, and the server only ever receives the minimum it needs.

The app ships two execution paths over the same UI and the same operations:

- **naive**: sends raw records to the server, as most apps do. It exists to be
  measured against.
- **protected**: classifies fields locally, decides per operation whether to
  compute locally or remotely, and transforms data before it leaves the browser.

A Privacy Inspector shows the real record, the outbound request, and exactly
what the server received, with every sensitive value highlighted.

> Status: the naive baseline, the Inspector and the leak measurement are in
> place. The protected path is under construction.

## Layout

| Folder | What it is |
|---|---|
| `web/` | React + Vite + TypeScript app |
| `server/` | Go API server (stateless) and request debug stream |
| `shared/` | Field catalog, operation registry, leak scanner (TypeScript) |
| `data/` | Seeded synthetic data generator (Python, standard library only) |
| `eval/` | Evaluation output (generated) |

## Run with containers

```sh
cp .env.example .env
docker compose up -d --build      # or: podman compose up -d --build
```

Open <http://localhost:8081>. The web container serves the app and proxies
`/v1/` to the API, so the browser talks to a single origin. Every container
drops all capabilities, runs as a non-root user and has a read-only filesystem.

To publish the API on `127.0.0.1:8080` for development:

```sh
docker compose -f compose.yaml -f compose.dev.yaml up -d --build
```

## Run for development

```sh
(cd server && go run .)          # API on :8080
(cd web && npm ci && npm run dev) # app on :5173
```

## Tests

```sh
(cd server && go test ./...)
(cd web && npm test && npx playwright test)   # unit tests, then the leak test
(cd data && python3 -m unittest discover -s tests)
```

The leak test drives every operation in a real browser, captures each outbound
request, and counts the known sensitive values it contained. The report is
written to `eval/out/`.

## Data

All data is synthetic and generated with a fixed seed:

```sh
(cd data && python3 -m gen.generate --out out --people 2000 --months 3 --seed 26 \
    --demo-out ../web/public/demo/suman.json)
```
