/**
 * DataToll gateway — the single source of truth (§1).
 *
 * The seller app, the operator console and the AI agent all read from the
 * state in store.js. Every mutation goes through store.recordEvent, which
 * pushes to the SSE stream, which is why the three surfaces stay in sync.
 *
 * Run: node server.js   (port 3000)
 */

const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const store = require("./store");
const { issueCertificate, isExpired } = require("./licence");

const app = express();
// The seller app posts the full CSV text, so the default 100kb body cap is too small.
app.use(express.json({ limit: "25mb" }));

// The seller app runs on the Vite dev server during development.
app.use((req, res, next) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Headers", "Content-Type, X-License-Token");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, "public")));
app.use(express.static(path.join(__dirname, "..", "public-metadata")));

// ---------------------------------------------------------------
// CSV parsing — the corpus is held in memory only (§5.1)
// ---------------------------------------------------------------
function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const header = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    return header.reduce((row, key, i) => {
      row[key] = cells[i] ?? "";
      return row;
    }, {});
  });
}

// Minimal quoted-field handling — enough for this corpus, which contains
// commas inside radiologist_impression.
function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// ---------------------------------------------------------------
// Seed the pre-registered dataset so the gateway and agent are demoable
// without running the seller app first (§2, §10 step 1).
// ---------------------------------------------------------------
function seed() {
  const seedPath = path.join(__dirname, "data", "passport.seed.json");
  const csvPath = path.join(__dirname, "data", "radiologysafe_nz_sample.csv");
  if (!fs.existsSync(seedPath) || !fs.existsSync(csvPath)) {
    console.warn("Seed files missing — gateway started with no datasets.");
    return;
  }
  const { dataset_id, passport } = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  const csv = fs.readFileSync(csvPath, "utf8");
  const corpus = parseCsv(csv);

  // Guard against the seed passport drifting from the file it describes.
  const actualHash = crypto.createHash("sha256").update(fs.readFileSync(csvPath)).digest("hex");
  if (actualHash !== passport.integrity_hash) {
    console.warn(`Seed hash mismatch: passport says ${passport.integrity_hash.slice(0, 12)}…, file is ${actualHash.slice(0, 12)}…`);
  }

  store.registerDataset({ dataset_id, passport, corpus });
  store.recordEvent(dataset_id, {
    type: "dataset_registered",
    actor: passport.owner,
    summary: `${passport.dataset_name} pre-registered — ${corpus.length} records, passport ${passport.passport_id}`,
  });
  console.log(`Seeded ${dataset_id}: ${corpus.length} records, hash ${actualHash.slice(0, 12)}…`);
}

// ---------------------------------------------------------------
// §5.1 POST /api/datasets — register (called by the seller app)
// ---------------------------------------------------------------
app.post("/api/datasets", (req, res) => {
  const { dataset_id, passport, corpus_csv } = req.body || {};
  if (!dataset_id || !passport || typeof corpus_csv !== "string") {
    return res.status(400).json({ error: "dataset_id, passport and corpus_csv are required" });
  }
  if (!passport.passport_id || !passport.dataset_name || !passport.integrity_hash) {
    return res.status(400).json({ error: "passport must include passport_id, dataset_name and integrity_hash" });
  }

  const corpus = parseCsv(corpus_csv);
  if (corpus.length === 0) return res.status(400).json({ error: "corpus_csv contained no data rows" });

  store.registerDataset({ dataset_id, passport, corpus });
  store.recordEvent(dataset_id, {
    type: "dataset_registered",
    actor: passport.owner,
    summary: `${passport.dataset_name} registered — ${corpus.length} records, passport ${passport.passport_id}`,
  });

  res.status(201).json({ dataset_id, passport_id: passport.passport_id });
});

// ---------------------------------------------------------------
// §5.2 / §5.4 GET /gateway/:datasetId
// No token -> 402 licence terms. Valid token -> full corpus.
// ---------------------------------------------------------------
app.get("/gateway/:datasetId", (req, res) => {
  const datasetId = req.params.datasetId;
  const dataset = store.getDataset(datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown_dataset" });

  const { passport } = dataset;
  const token = req.headers["x-license-token"];

  if (!token) {
    store.recordEvent(datasetId, {
      type: "licence_requested",
      actor: req.headers["x-datatoll-client"] || "unidentified AI client",
      summary: "Requested access without a licence — 402 issued with licence terms",
    });

    return res.status(402).json({
      error: "payment_required",
      dataset_id: datasetId,
      dataset_name: passport.dataset_name,
      owner: passport.owner,
      passport_id: passport.passport_id,
      permitted_use: passport.permitted_use,
      prohibited_use: passport.prohibited_use,
      quality_disclosure: {
        row_count: passport.quality.row_count,
        completeness_pct: passport.quality.completeness_pct,
        class_balance_note: passport.quality.class_balance_note,
        site_concentration_note: passport.quality.site_concentration_note,
      },
      licence_tiers: [
        {
          type: "bulk",
          price_nzd: passport.licence.bulk_price_nzd,
          term_months: passport.licence.term_months,
          unit: `full corpus, licensed for ${passport.licence.term_months} months`,
        },
      ],
      payment_endpoint: `/gateway/${datasetId}/pay`,
      integrity_hash: passport.integrity_hash,
    });
  }

  const licence = store.findLicenceByToken(datasetId, token);
  if (!licence) return res.status(403).json({ error: "invalid_token" });

  if (isExpired(licence.certificate)) {
    return res.status(403).json({ error: "licence_expired", expires_at: licence.certificate.expires_at });
  }

  // Delivery is allowed repeatedly within the term — it is a licence, not a
  // one-shot download (§5.4).
  store.recordEvent(datasetId, {
    type: "corpus_delivered",
    actor: licence.certificate.licensee,
    summary: `Full corpus delivered — ${dataset.corpus.length} records under ${licence.certificate.licence_id}`,
  });

  res.json({
    licence_id: licence.certificate.licence_id,
    expires_at: licence.certificate.expires_at,
    record_count: dataset.corpus.length,
    records: dataset.corpus,
    integrity_hash: passport.integrity_hash,
  });
});

// ---------------------------------------------------------------
// §5.3 POST /gateway/:datasetId/pay — simulated settlement, real certificate
// ---------------------------------------------------------------
app.post("/gateway/:datasetId/pay", (req, res) => {
  const datasetId = req.params.datasetId;
  const dataset = store.getDataset(datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown_dataset" });

  const { licensee, intended_use } = req.body || {};
  if (!licensee) return res.status(400).json({ error: "licensee is required" });

  const certificate = issueCertificate({
    licenceId: store.nextLicenceId(),
    datasetId,
    passport: dataset.passport,
    licensee,
    intendedUse: intended_use || "",
  });
  const token = store.newToken();

  store.addLicence(datasetId, certificate, token);
  store.recordEvent(datasetId, {
    type: "payment_settled",
    actor: licensee,
    summary: `Bulk licence ${certificate.licence_id} issued — expires ${certificate.expires_at.slice(0, 10)}`,
    amount_nzd: certificate.price_nzd,
  });

  res.json({ certificate, token });
});

// ---------------------------------------------------------------
// §5.5 POST /gateway/:datasetId/declined — the agent refused to buy
// ---------------------------------------------------------------
app.post("/gateway/:datasetId/declined", (req, res) => {
  const datasetId = req.params.datasetId;
  const dataset = store.getDataset(datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown_dataset" });

  const { licensee, reason, clause_cited } = req.body || {};
  store.recordEvent(datasetId, {
    type: "purchase_declined",
    actor: licensee || "unidentified AI client",
    summary: `Purchase declined — ${reason || "no reason given"}${clause_cited ? ` (cited: ${clause_cited})` : ""}`,
  });

  res.json({ ok: true });
});

// ---------------------------------------------------------------
// §5.6 POST /api/verify — re-check a file against the registered hash
// ---------------------------------------------------------------
app.post("/api/verify", (req, res) => {
  const { dataset_id, hash } = req.body || {};
  const dataset = store.getDataset(dataset_id);
  if (!dataset) return res.status(404).json({ error: "unknown_dataset" });

  const registered = dataset.passport.integrity_hash;
  const match = typeof hash === "string" && hash.toLowerCase() === registered.toLowerCase();

  store.recordEvent(dataset_id, {
    type: "integrity_verified",
    actor: dataset.passport.owner,
    summary: match
      ? "File re-verified against passport — hash matches"
      : "File re-verified against passport — HASH MISMATCH, file has been altered",
  });

  res.json({ match, registered_hash: registered });
});

// ---------------------------------------------------------------
// §5.7 GET /api/dashboard/:datasetId
// ---------------------------------------------------------------
app.get("/api/dashboard/:datasetId", (req, res) => {
  const dataset = store.getDataset(req.params.datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown_dataset" });

  const now = new Date();
  const active = dataset.licences.filter((l) => !isExpired(l.certificate, now));

  res.json({
    royalty_balance_nzd: dataset.royalty_balance_nzd,
    active_licences: active.length,
    declined_requests: dataset.events.filter((e) => e.type === "purchase_declined").length,
    licences: dataset.licences.map((l) => ({
      licence_id: l.certificate.licence_id,
      licensee: l.certificate.licensee,
      expires_at: l.certificate.expires_at,
      price_nzd: l.certificate.price_nzd,
    })),
    events: dataset.events.slice(0, 50),
  });
});

// The dataset an agent should go after: the most recently registered one,
// falling back to the seed. Lets the seller register a dataset and have the
// agent target it without anyone editing a config.
app.get("/api/datasets", (req, res) => {
  const ids = Object.keys(store.state.datasets);
  res.json({
    latest: store.latestDatasetId() || ids[0] || null,
    datasets: ids.map((id) => ({
      dataset_id: id,
      dataset_name: store.state.datasets[id].passport.dataset_name,
      registered_at: store.state.datasets[id].passport.registered_at,
    })),
  });
});

// Passport lookup, so the seller app can render it after a refresh.
app.get("/api/datasets/:datasetId", (req, res) => {
  const dataset = store.getDataset(req.params.datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown_dataset" });
  res.json({ dataset_id: req.params.datasetId, passport: dataset.passport, record_count: dataset.corpus.length });
});

// ---------------------------------------------------------------
// §5.8 GET /events — SSE
// ---------------------------------------------------------------
app.get("/events", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  store.recentEvents().forEach((event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  });

  const onEvent = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  store.bus.on("event", onEvent);

  // Comment heartbeat so intermediaries do not close an idle stream.
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20_000);

  req.on("close", () => {
    clearInterval(heartbeat);
    store.bus.off("event", onEvent);
  });
});

// ---------------------------------------------------------------
// Agent trace — narration of a single agent run, for the agent view.
// The gateway only relays it; nothing here touches the ledger.
// ---------------------------------------------------------------
app.post("/api/agent-trace", (req, res) => {
  const { run_id, step, status } = req.body || {};
  if (!run_id || !step) return res.status(400).json({ error: "run_id and step are required" });
  store.recordAgentTrace({ run_id, step, status: status || "done", data: req.body.data || null, at: new Date().toISOString() });
  res.json({ ok: true });
});

app.get("/api/agent-trace", (req, res) => {
  res.json(store.currentAgentTrace());
});

app.get("/agent-events", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  // Replay the run in progress so a page opened mid-run is not blank.
  const trace = store.currentAgentTrace();
  if (trace.run_id) {
    res.write(`data: ${JSON.stringify({ run_id: trace.run_id, step: "run_start", status: "done", data: trace.meta })}\n\n`);
    for (const s of trace.steps) res.write(`data: ${JSON.stringify(s)}\n\n`);
  }

  const onTrace = (entry) => res.write(`data: ${JSON.stringify(entry)}\n\n`);
  store.bus.on("agent_trace", onTrace);
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20_000);

  req.on("close", () => {
    clearInterval(heartbeat);
    store.bus.off("agent_trace", onTrace);
  });
});

// ---------------------------------------------------------------
// Starts an agent run from the browser, so the demo can be driven by clicking
// a prompt instead of switching to a terminal.
//
// The command is fixed and the only thing the caller controls is a flag chosen
// from a whitelist — no request text ever reaches the command line, and no
// shell is involved. There is no authentication anywhere in this build (see
// README), so keeping this surface this narrow is what makes it safe to expose.
// ---------------------------------------------------------------
const SCENARIOS = { compliant: [], denied: ["--denied"] };
let agentRunning = false;

app.post("/api/agent-run", (req, res) => {
  const scenario = String((req.body || {}).scenario || "compliant");
  if (!Object.prototype.hasOwnProperty.call(SCENARIOS, scenario)) {
    return res.status(400).json({ error: "unknown scenario" });
  }
  if (agentRunning) return res.status(409).json({ error: "a run is already in progress" });

  const agentPath = path.join(__dirname, "..", "agent", "agent.js");
  if (!fs.existsSync(agentPath)) return res.status(500).json({ error: "agent.js not found" });

  agentRunning = true;
  const child = spawn(process.execPath, [agentPath, ...SCENARIOS[scenario]], {
    cwd: path.dirname(agentPath),
    env: process.env,
    stdio: "ignore",
    detached: false,
  });
  child.on("error", () => { agentRunning = false; });
  child.on("exit", () => { agentRunning = false; });

  res.status(202).json({ started: true, scenario });
});

app.get("/api/agent-run", (req, res) => res.json({ running: agentRunning }));

app.get("/console", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "console.html"));
});

app.get("/agent", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "agent.html"));
});

// ---------------------------------------------------------------
// In production the gateway also serves the built seller app, so the whole
// thing is one origin and one deployment — no CORS, no proxy, and the SSE
// streams the dashboard subscribes to are same-origin.
//
// Registered last so it can never shadow /gateway, /api, /events or the two
// console pages above. In development the Vite dev server handles this instead.
// ---------------------------------------------------------------
const SELLER_DIST = path.join(__dirname, "..", "seller", "dist");
if (fs.existsSync(SELLER_DIST)) {
  app.use(express.static(SELLER_DIST));
  app.get(/^\/(?!api|gateway|events|agent-events|console|agent\b).*/, (req, res, next) => {
    if (req.method !== "GET") return next();
    res.sendFile(path.join(SELLER_DIST, "index.html"));
  });
  console.log("Serving the built seller app from seller/dist");
}

const PORT = process.env.PORT || 3000;
seed();
app.listen(PORT, () => {
  console.log(`\nDataToll gateway    http://localhost:${PORT}`);
  console.log(`Operator console    http://localhost:${PORT}/console`);
  console.log(`Agent view          http://localhost:${PORT}/agent`);
  console.log(`Discoverability     http://localhost:${PORT}/llms.txt\n`);
});
