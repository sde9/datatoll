# DataToll

**A licensing gateway for closed datasets.** A data owner registers a dataset, it
receives a verifiable passport, and it becomes available to AI systems through a
paid licence handshake instead of a download link.

The buyer is a machine, not a person.

---

## The idea in one paragraph

Valuable data is closed because there is no way to sell access to it safely. You
either hand over a copy and lose control, or you keep it locked and it earns
nothing. DataToll puts a tollgate in front of the data: an AI client that asks
for it gets `HTTP 402 Payment Required` and the licence terms in a form it can
read — what it may do, what it may not, what the data costs, and what is wrong
with the data. The client decides for itself whether its task is permitted,
buys a licence, and receives a signed certificate recording exactly what it was
allowed to do. The owner watches the royalties arrive, and sees the refusals too.

---

## Architecture

```
┌──────────────────┐        ┌─────────────────────┐        ┌──────────────────┐
│  SELLER APP      │        │      GATEWAY        │        │   AI AGENT       │
│  (browser)       │        │  (single source     │        │  (terminal or    │
│                  │        │   of truth)         │        │   agent view)    │
│ register dataset ├───────▶│                     │◀───────┤ GET  → 402       │
│ hash + profile   │        │  in-memory store    │        │ Claude decides   │
│ passport issued  │        │  SSE event stream   ├───────▶│ POST /pay        │
│                  │        │                     │        │ certificate saved│
│ DASHBOARD ◀──────┼── SSE ─┤  OPERATOR CONSOLE   │───────▶│ GET  → corpus    │
│ royalties live   │        │  AGENT VIEW         │        │ Claude analyses  │
└──────────────────┘        └─────────────────────┘        └──────────────────┘
```

Every mutation to gateway state appends to an event log and emits on an SSE
stream. There is no other write path — that is what keeps the surfaces
consistent. When the agent buys, the console logs it and the seller's balance
moves within one second, without a page refresh.

---

## What is real, and what is not

Judges and buyers both deserve a straight answer, so here it is.

**Real**

- SHA-256 integrity fingerprinting, computed client-side — the dataset file is
  never uploaded to produce the hash or the quality profile
- Quality profiling: completeness, duplicate rows, class balance, site concentration
- The `HTTP 402` handshake and the machine-readable licence body
- Licence certificate issuing, and its **HMAC-SHA256 signature over the canonical
  certificate** — real crypto, demo key (see below)
- Licence expiry and enforcement (`403 licence_expired` past the term)
- Retrieval metering and the royalty ledger
- The Server-Sent Events stream all three surfaces read from
- Both Claude calls: the licence decision, and the analysis of the purchased corpus
- The refusal — when a task engages a prohibited clause, nothing is sold

**Simulated**

- **Money movement.** `POST /pay` issues a certificate immediately; no payment
  rail is involved. This is labelled in the UI, not buried here.
- **The identity of the AI client.** The agent asserts who it is; nothing verifies it.
- **Institutional verification of the provenance claims.** The consent basis and
  ownership are self-declared. The hash proves the file has not changed; it does
  not prove the owner had the right to license it.

**What we do not claim**

Nothing here stops a licensed buyer from copying the corpus after they receive
it. Bulk licensing accepts that risk. What it answers with is provable
attribution — the integrity hash, the signed certificate, and canary records on
the roadmap — so that a leak becomes evidence rather than a mystery.

---

## Running it

Requires Node 18+ and an Anthropic API key.

```bash
cp .env.example .env      # paste your key into ANTHROPIC_API_KEY=
(cd gateway && npm install)
(cd seller  && npm install)
```

**Terminal 1 — the gateway** (port 3000):

```bash
cd gateway && node server.js
```

**Terminal 2 — the seller app** (port 5173):

```bash
cd seller && npm run dev
```

Then open:

| Surface | URL |
|---|---|
| Seller console — register, passport, royalties | http://localhost:5173 |
| Agent view — why a machine bought, or refused | http://localhost:3000/agent |
| Gateway operator console — the raw event ledger | http://localhost:3000/console |
| Discoverability files | http://localhost:3000/llms.txt · http://localhost:3000/croissant.jsonld |

The agent runs from the browser (click a task in the agent view) or from a
terminal:

```bash
cd agent
node agent.js            # permitted task  → licence bought, corpus analysed
node agent.js --denied   # prohibited task → purchase refused, nothing sold
```

**For the live demo sequence, see [DEMO.md](DEMO.md).**

`RadiologySafe NZ` is pre-registered at boot, so the gateway and the agent are
demoable without touching the seller app.

---

## Deploying

The gateway holds state in memory, streams Server-Sent Events, and spawns a
child process to run the agent. **It cannot run on serverless functions**
(Vercel, Netlify, Lambda) — those are stateless, time-limited, and cannot hold
an open SSE connection. Use a host that runs a long-lived process: Render,
Railway, Fly.io, or any VM or container.

One service serves everything. When `seller/dist` exists the gateway serves the
built console at `/`, so there is no CORS and no proxy in production.

| Setting | Value |
|---|---|
| Build command | `npm run build` |
| Start command | `npm start` |
| Environment | `ANTHROPIC_API_KEY`, and `DATATOLL_SIGNING_SECRET` for a non-demo signing key |
| Port | Taken from `PORT`, defaults to 3000 |

After deploying, point the metadata at the real origin: `contentUrl` in
[`public-metadata/croissant.jsonld`](public-metadata/croissant.jsonld) and the
endpoint URLs in [`public-metadata/llms.txt`](public-metadata/llms.txt) still say
`localhost:3000`.

## Discoverability

An AI system has to be able to find a locked dataset without being given access
to it. Two static files at the gateway root do that:

- **`/llms.txt`** — what DataToll is, which datasets exist, that the content is
  locked, the licence terms, and the exact call sequence to obtain a licence.
- **`/croissant.jsonld`** — schema.org/Dataset metadata with `creator`,
  `license`, `usageInfo`, the field-level `recordSet`, and a distribution that
  points at the gateway endpoint and is marked as requiring a licence.

---

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/datasets` | Register a dataset (passport + CSV text) |
| `GET` | `/gateway/:id` | No token → `402` + licence terms and quality disclosure |
| `GET` | `/gateway/:id` | With `X-License-Token` → `200` + full corpus |
| `POST` | `/gateway/:id/pay` | Simulated settlement → signed certificate + token |
| `POST` | `/gateway/:id/declined` | Agent reports a refusal to the owner |
| `POST` | `/api/verify` | Re-check a client-computed hash against the passport |
| `GET` | `/api/dashboard/:id` | Royalty balance, licences, declined count, events |
| `GET` | `/events` | SSE — the ledger stream |
| `GET` | `/agent-events` | SSE — the current agent run's reasoning |
| `POST` | `/api/agent-run` | Start an agent run (`compliant` \| `denied`) |

Invalid token → `403`. Expired licence → `403 licence_expired`. Corpus delivery
is repeatable within the term: it is a licence, not a one-shot download.

---

## Deliberate limitations

These are choices, not oversights.

- **No authentication anywhere.** Out of scope for this build. The agent-run
  endpoint is therefore kept deliberately narrow: a fixed command, no shell, and
  the only caller-controlled value is a scenario name checked against a whitelist.
- **State is in memory.** Restarting the gateway clears every dataset, licence
  and royalty. This is rehearsed, and the seller dashboard self-heals to whatever
  dataset the gateway holds after a restart.
- **The signing key is a demo constant.** `DATATOLL_SIGNING_SECRET` overrides it;
  without that it falls back to a hardcoded value committed to this repo. The
  signature algorithm is real HMAC-SHA256 over the canonical certificate, and
  tampering with a stored certificate fails verification. The key is not a secret.
- **Bulk licences only.** No per-record retrieval tier — training data is bought
  in bulk, and it keeps the story one thing rather than two.
- **One corpus of 504 records.** A sample, not the full collection. The agent
  notices this and says so.

---

## Repository

```
datatoll/
├── DEMO.md                   # the live demo runbook
├── gateway/
│   ├── server.js             # Express app, API, SSE
│   ├── store.js              # in-memory state + event emitter
│   ├── licence.js            # certificate issuing and HMAC signing
│   ├── public/console.html   # operator console
│   ├── public/agent.html     # agent view
│   └── data/                 # sample corpus + seed passport
├── seller/                   # React (Vite) — the data owner console
├── agent/agent.js            # the AI client
└── public-metadata/          # llms.txt, croissant.jsonld
```

`.env` is gitignored, and so are the certificates the agent buys at runtime.
