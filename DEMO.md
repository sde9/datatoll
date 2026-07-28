# DataToll — demo runbook

Everything below runs on one laptop with no internet except the Claude API call.
Read it once before you present; it is written to be followed live.

---

## Before you start (do this once)

```bash
cd datatoll
cp .env.example .env          # then paste your key into ANTHROPIC_API_KEY=
(cd gateway && npm install)
(cd seller  && npm install)
```

Check the key is there — the agent reads `.env` from the repo root by itself:

```bash
grep -c ANTHROPIC_API_KEY .env
```

---

## Starting up (2 minutes before you speak)

Two terminals.

**Terminal 1 — the gateway.** Everything else reads from it.

```bash
cd gateway && node server.js
```

It prints the three URLs. Leave it running.

**Terminal 2 — the seller app.**

```bash
cd seller && npm run dev
```

**Restart the gateway right before you present.** Its state is in memory, so a
restart clears every rehearsal licence and gives you a balance of NZ$0 and an
empty activity log. This is the single most important pre-flight step — a
dashboard that already says NZ$18,500 kills the moment when it moves.

---

## Your screen layout

Four windows. Put the two live surfaces side by side; they are the ones that
move while you talk.

| Window | URL | What it is |
|---|---|---|
| **Seller dashboard** | `http://localhost:5173` | The data owner's side — royalties, licences, activity |
| **Agent view** | `http://localhost:3000/agent` | The buyer's side — why a machine bought or refused |
| **Gateway console** | `http://localhost:3000/console` | The infrastructure's side — the raw event ledger |
| Terminal 1 | — | Gateway logs, only if something goes wrong |

The seller dashboard and the agent view are the two you drive. The console is
what you point at when someone asks whether any of this is real.

---

## The run (about 4 minutes)

### Act 1 — the owner registers a dataset (~90 s)

On **the seller app**, step 1 *Dataset details*:

1. **Name** — `RadiologySafe NZ — De-identified Imaging Studies`
2. **Owner organisation** — `Southern Imaging Consortium`
3. **Consent basis** — tick *Research agreement with participating providers*
4. **Permitted use** — tick *model training*, *model evaluation*, *research*
5. **Prohibited use** — tick *re-identification*, *resale*, *autonomous clinical
   decisions*, *biometric use*
6. **Licence terms** — price `18500`, term `12`
7. **Dataset file** — choose `gateway/data/radiologysafe_nz_sample.csv`

> The prohibited-use ticks are the ones that matter. Say so as you tick them:
> *"This is the clause the machine has to obey later."*

Click **Run integrity & quality checks**. Six checks appear one at a time.

**The line worth saying out loud:** *"All of this is computed in the browser.
The file has not been uploaded — this hash comes off the bytes on my own disk."*

Point at what the profile found: **99.95% complete, 4 duplicate rows,
pneumothorax 2.8%, Canterbury 48.2%.** Then:

> *"The seller is publishing the defects, not hiding them. Remember the 2.8% —
> it comes back at the end."*

Click **Issue passport & open the gateway**. The passport appears; the gateway
console logs `dataset_registered`.

### Act 2 — the integrity check (~30 s, optional but cheap)

On the passport screen, **Verify a file against this passport** → choose
`gateway/data/radiologysafe_nz_sample_modified.csv`.

Red mismatch, both hashes shown side by side. The console logs
`integrity_verified`.

> *"Someone altered one row. The passport catches it, and the owner sees that
> somebody checked."*

### Act 3 — the agent buys (~2 min)

Switch to **the agent view**. Two operator briefs are on screen.

Read the first one aloud, then **click it**.

Now narrate the rail as it fills in — do not rush this, it is the whole pitch:

| Stage | What to say |
|---|---|
| **Discover** | *"No download link. It gets a 402 and the terms in a form it can read."* |
| **Read terms** | *"Permitted in green, prohibited in red, and the defects disclosed before any money moves."* |
| **Decide** | *"Claude is deciding, and it has to cite the clause it relied on."* |
| **Settle** | *"Signed certificate. The buyer keeps its own proof of what it was allowed to do."* |
| **Retrieve** | *"504 records, and the hash matches the certificate."* |
| **Assess** | The chart. |

**Point at the seller dashboard the moment Settle turns green** — the balance
jumps to NZ$18,500 in the same second, with no refresh.

At the chart, land the close:

> *"It bought the data, then looked at it. 14 pneumothorax cases. It is telling
> its own operator not to publish this result — and the passport disclosed that
> before it paid. The quality rank told the truth."*

### Act 4 — the refusal (~45 s)

Back on **the agent view**, read the second brief aloud and **click it**.

It stops at Decide. `PROHIBITED` sits next to `WITHIN BUDGET`.

> *"It could afford it. NZ$18,500 against a NZ$60,000 budget. It refused anyway,
> and it cited the clause. The licence was machine-readable, and the machine
> obeyed it."*

Point at the seller dashboard: **Declined requests: 1**, with the reason in the
activity log.

> *"The owner just found out that someone wanted their data for a prohibited
> purpose — and was stopped."*

---

## If something goes wrong

| Symptom | Fix |
|---|---|
| Agent view says *Could not start the agent* | Gateway is not running, or `.env` has no key |
| Agent stops at Discover | Gateway restarted after the seller registered — re-register, or the agent will target the seeded dataset |
| Dashboard says the dataset is gone | Gateway restarted. It self-heals to the latest dataset; reload if it does not |
| A run seems stuck | Claude call in flight. Give it ~20 s before touching anything |
| Everything is wedged | Restart the gateway, reload both browser tabs, start from Act 3 — the seeded dataset is always there |

**The safety net:** the gateway ships with `RadiologySafe NZ` pre-registered. You
can skip Act 1 entirely and go straight to the agent view, and every number in
Acts 3 and 4 will be identical. If the seller app misbehaves on stage, drop it
and carry on — the demo still lands.

**Record a screen capture of the full sequence succeeding** and have it cued
before you start.

---

## Questions you will get

**"Is the money real?"**
No, and it is labelled as simulated in the UI. The 402 handshake, the licence
decision, the certificate and its HMAC signature, licence expiry, the metering
and the event stream are all real.

**"What stops the buyer copying the corpus afterwards?"**
Nothing — bulk licensing accepts that risk, and we do not claim otherwise. What
it buys you is provable attribution: the integrity hash, the signed certificate,
and canary records on the roadmap. A leak becomes evidence instead of a mystery.

**"Did you hardcode the decision?"**
No. Register a dataset with different permitted uses and the agent reasons
against those instead — during the build it refused a task that did not fit a
licence permitting only `model training`, and said why.

**"Where does the price come from?"**
NZ$36.71 per study. Radiologist labelling time, de-identification and consent
administration cost roughly NZ$20–38 per study to produce. Free corpora like
MIMIC-CXR are research-only, which is exactly why a consented, commercially
licensable one is worth paying for.
