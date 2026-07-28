# DataToll — engineering handoff

For whoever picks this up next. [README.md](README.md) is the product story and
[DEMO.md](DEMO.md) is the stage runbook — this file is the one that saves you an
afternoon.

Built 28–29 July 2026 against `03 Requirements & Scope` and the DataToll build
specification. ~2,800 lines across four surfaces.

---

## 1. Do these three things first

1. **Rotate the Anthropic API key.** The key currently in `.env` was pasted into
   a chat transcript during the build. It works, and it is a liability. Revoke it
   at [console.anthropic.com](https://console.anthropic.com/settings/keys) and
   issue a new one. `.env` is gitignored and the key appears in no tracked file —
   verified — but that does not undo the transcript.
2. **Read §4 (decisions) before changing anything.** Several things that look
   arbitrary are load-bearing.
3. **Delete `_superseded/`** once you are confident nothing there is wanted. It
   holds the first-day prototype (a different gateway on port 4000 with a
   retrieval-pricing tier and an x402 header demo) that the build spec replaced.
   Nothing in the current build imports from it.

---

## 2. Where things live

```
datatoll/
├── README.md              # product + honesty rules. Judges read this.
├── DEMO.md                # the 4-minute stage sequence
├── HANDOFF.md             # you are here
├── .env                   # ANTHROPIC_API_KEY. Gitignored. ROTATE IT.
├── .env.example
│
├── gateway/               # THE source of truth. Port 3000.
│   ├── server.js   (440)  # all HTTP + SSE
│   ├── store.js    (152)  # state, event bus, agent trace
│   ├── licence.js   (76)  # certificate issuing + HMAC
│   ├── public/console.html (190)  # operator console
│   ├── public/agent.html   (448)  # agent view
│   └── data/              # corpus, modified copy, seed passport
│
├── seller/                # React + Vite. Port 5173. Data owner console.
│   ├── src/App.jsx        # step nav + state
│   ├── src/lib/crypto.js  # SHA-256 + CSV profiling, client-side only
│   └── src/pages/         # Register, Checks, Passport, Dashboard
│
├── agent/agent.js  (461)  # the AI client. Node stdlib only.
│   └── licences/          # certificates it bought. Gitignored.
│
└── public-metadata/       # llms.txt + croissant.jsonld, served at gateway root
```

**Dependencies are deliberately thin.** Gateway: Express only. Agent: nothing —
Node 18+ stdlib, raw `fetch` to the Claude API. Seller: React + Vite, no UI
library, no chart library, plain CSS. Fewer things to break at 2 AM.

---

## 3. How it fits together

```
seller (5173) ──POST /api/datasets──▶ gateway (3000) ◀──GET 402──── agent
      ▲                                   │  │                         │
      └────── SSE /events ────────────────┘  └── SSE /agent-events ────▶ agent view
```

**One write path.** Every state mutation goes through `store.recordEvent()`,
which appends to the dataset's event log and emits on the bus. That is the only
reason three browser surfaces stay consistent. If you add a mutation that
bypasses it, the surfaces will silently drift — this is the single most
important invariant in the codebase.

**Two SSE streams, deliberately separate:**

| Stream | Carries | Why separate |
|---|---|---|
| `/events` | The ledger — the 6 event types from the spec | This is the gateway's record of what was sold |
| `/agent-events` | One agent run's reasoning | A client's narration must not pollute the sales ledger |

Only the most recent agent run is retained (`store.agentTrace`). Restarting a run
clears it.

---

## 4. Decisions you should know about before you change things

### Things that deviate from, or extend, the original spec

| What | Why |
|---|---|
| Price NZ$31,000 → **NZ$18,500** | Requested. Derived from production cost: radiologist labelling (NZ$9–19/study) + de-identification/QA (NZ$6–10) + consent admin (NZ$5–9) ⇒ NZ$20–38. NZ$18,500 / 504 = NZ$36.71. Defensible in Q&A, which NZ$61/study was not. |
| **Agent view** (`/agent`) | Not in the spec. Added so the agent's reasoning is visible to a room, not just a terminal. |
| `POST /api/agent-run` | Not in the spec. Lets the demo be driven by clicking a prompt. **Security note below.** |
| `GET /api/datasets` + agent targets the *latest* registered dataset | Without it, the seller registers dataset A and the agent buys hardcoded dataset B — the "three surfaces, one transaction" claim breaks. `DATASET_ID` env var still pins it. |
| Seller form has **no prefilled values**; IDs are derived | Requested. `dataset_id` and `passport_id` come from the file's own SHA-256, so the same file always registers under the same ID and there is no required text field a user can leave blank. |
| Consent basis / permitted / prohibited use are **checkbox groups** | Requested. Also better: an agent cannot reason reliably about a clause each seller types differently. Controlled vocabulary in `Register.jsx`. |
| Prohibited use kept (not in the requested field list) | Without it the licence has no teeth and the refusal scenario stops existing. |
| Model `claude-opus-5`, `effort: low`, structured outputs | Structured outputs remove the "model wrapped JSON in markdown fences" failure mode on stage. `effort: low` keeps the demo brisk. **Thinking is on by default on Opus 5 and counts against `max_tokens`** — that is why the budgets are 3–4k, not 1k. Lower them and the response truncates mid-JSON. |

### Methodological decision worth defending

**Completeness excludes `secondary_finding` and `finding_severity`.** A study with
`primary_finding = no_finding` legitimately has no secondary finding and no
severity. Counting those 839 blanks as "missing" would report 92% completeness
and misrepresent the corpus. Counting only the 5 genuinely absent values in
required columns gives **99.95%**, which matches the seed passport. The
constant is `CONDITIONAL_COLUMNS` in `seller/src/lib/crypto.js`; the UI shows
both numbers so the exclusion is visible, not hidden.

If you add a dataset with different conditional columns, this list needs to
change — it is currently corpus-specific.

### Security posture

There is **no authentication anywhere**, by design and stated in the README. That
makes `POST /api/agent-run` the one endpoint worth understanding before you
extend it:

- The command is fixed (`process.execPath`, a path built from `__dirname`).
- **No shell** — `spawn` with an argv array.
- The only caller-controlled value is `scenario`, checked against a whitelist
  (`SCENARIOS` in `server.js`). Anything else returns `400 unknown scenario`.
  Verified with `{"scenario":"; rm -rf /"}`.

If you widen this endpoint — e.g. to accept a custom task string — **do not
interpolate it into the command line.** Pass it via env or stdin, and keep the
argv fixed.

---

## 5. Bugs already found and fixed — do not reintroduce them

| Bug | Cause | Fix |
|---|---|---|
| Bar chart rendered as nothing | `.fill` is a `<span>` → `display: inline` → width/height ignored, 0×0. Dark-on-dark, invisible to the eye | `display: block` on `.fill` in `agent.html`. Found by measuring `getBoundingClientRect()`, not by looking |
| `pneumothorax` missing from the chart | It ranks 7th; the chart showed top 6. That contrast is the entire point of the visual | Chart parses the class names out of the passport's own `class_balance_note` and guarantees them a row. Generic — works for any dataset |
| `400 dataset_id … required` on step 2 | Removed those fields from the form but `Checks.jsx` still read them → `undefined` in the POST | IDs derived from the hash (`deriveIds()`), no text field to leave blank |
| Dashboard stuck on "Connecting…" forever | Gateway restart clears in-memory state; the page held a dead dataset id and swallowed the 404 in a loop | Dashboard re-resolves to the gateway's latest dataset on 404, and says so plainly if there is none |
| Agent view animation froze in a background tab | `requestAnimationFrame` is throttled in unfocused tabs (this was in the superseded prototype) | Synchronous reflow instead of rAF |

---

## 6. Gotchas

- **Gateway state is in memory.** Every restart wipes datasets, licences and
  royalties. The seeded `RSNZ-CHEST-2026` returns automatically. This is the
  intended reset mechanism before a demo, not a bug — but it means the seller app
  and the agent must tolerate it, and they now do.
- **Agent trace is fire-and-forget.** `trace()` in `agent.js` swallows every
  error. If the gateway is down the terminal run still completes. Never make it
  throw — the view is optional, the run is not.
- **StrictMode double-invokes effects in dev.** `Checks.jsx` guards with
  `started.current`. If you add another sequenced effect, guard it too.
- **Vite blocks `/@fs/` reads outside the project root.** This only matters if you
  try to automate the file input in a browser test; it is not a runtime issue.
- **`agent/licences/*.json` is gitignored** but the directory is tracked. Two
  certificates from build-time runs are on disk locally; they are not committed.
- **The seller's file input has an ordering constraint.** `Register.jsx` sets the
  CSV text *before* the file object, because the next screen keys off the file
  and would otherwise render with contents that have not arrived.

---

## 7. Verified — and how

Everything below was checked, not assumed.

| Claim | Evidence |
|---|---|
| Client-side profiling reproduces the seed passport exactly | Ran `seller/src/lib/crypto.js` under Node against the real CSV: hash, 504 rows, 21 cols, 99.95%, 5 missing, 839 conditional, 4 duplicates, both prose notes — 9/9 match |
| 402 body matches the spec literally | `curl` diff against §5.2 |
| Certificate signature is real | `verify()` returns true; mutating `price_nzd` → false |
| Corpus delivery is repeatable within term; bad token rejected | 200 twice, `403` on a bogus token |
| Ledger is not polluted by agent traces | `/events` contains 0 trace entries; only the 6 spec event types present |
| Both agent scenarios, cold start | **38 s** (spec allows 120) |
| Decision logic is not hardcoded | Registered an unrelated dataset permitting only `model training`; the agent **refused** the evaluation task and cited the clause |
| Metadata served | `llms.txt` 200 `text/plain`; `croissant.jsonld` 200 `application/ld+json`, 21 fields, distribution marked as requiring a licence |
| No key in tracked files | Searched the tree for the key prefix — only `.env` matches, and `.env` is gitignored |

**Not verified:** the seller flow was exercised end-to-end with a synthetic CSV
injected via DevTools (Vite blocks reading the real file over `/@fs/`). The real
file's maths is verified separately under Node. Someone should click through
Register → Checks → Passport with the actual `radiologysafe_nz_sample.csv`
by hand once. It is the last untested-by-human path.

---

## 8. Open items

**Spec step 9 — deploy — is not done.** Everything runs locally. To put it
online you need: a host for the gateway (it is a plain Express app), the seller
app built (`npm run build`) and served statically, `ANTHROPIC_API_KEY` in the
host's environment, and the `contentUrl` in `croissant.jsonld` plus the URLs in
`llms.txt` pointed at the real origin instead of `localhost:3000`.

**Known-and-accepted gaps** (documented in the README, do not treat as bugs):

- No authentication anywhere
- No persistence — a database is the obvious first production change
- Payment settlement is simulated
- The AI client's identity is asserted, never verified
- Provenance claims are self-declared; the hash proves the file is unchanged, not
  that the owner had the right to license it
- Nothing stops a licensed buyer copying the corpus afterwards. The honest answer
  is provable attribution — hash, signed certificate, canary records on the
  roadmap — so a leak becomes evidence rather than a mystery. **Do not let this
  claim drift in the pitch.**

**If you want the next most valuable thing:** persistence, then authentication,
then canary records. In that order — the first two are what make it a product,
the third is what makes the leak story real rather than promised.
