/**
 * DataToll — Licensed Data Gateway
 * "Every access licensed. Every owner rewarded."
 *
 * Real HTTP 402 handshake demo server, implementing the API contract in
 * `03 Requirements & Scope` §8 plus the passport registry the seller-side
 * app registers into (§7.1).
 *
 * Run locally:   node server.js
 * Seller app:    http://localhost:4000/app/
 * Terminal demo: see demo-commands.md
 *
 * State (passports, royalty balances, activity, issued tokens) lives in
 * memory and resets on restart (NFR3 / A-MVP-2) — fine for a rehearsed
 * demo, explicitly not production-ready.
 */

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------------------------------------------------------------
// Passport registry (§7.1). The demo ships with one pre-registered
// dataset so the terminal demo works from a cold start; the seller app
// adds more at runtime via POST /api/datasets.
// ---------------------------------------------------------------
const registry = new Map();
let passportSeq = 183;

function nextPassportId() {
  passportSeq += 1;
  return `DPP-NZ-${new Date().getFullYear()}-${String(passportSeq).padStart(6, "0")}`;
}

function newLedger() {
  return { royaltyBalanceNZD: 0, retrievalCount: 0, activityLog: [] };
}

function logEvent(dataset, entry) {
  dataset.ledger.activityLog.unshift({ ...entry, time: new Date().toISOString() });
  if (dataset.ledger.activityLog.length > 50) dataset.ledger.activityLog.pop();
}

const seedRecords = [
  { id: "R-00042", modality: "X-Ray", region: "chest", finding_code: "NORMAL" },
  { id: "R-00043", modality: "CT", region: "abdomen", finding_code: "FOLLOWUP" },
  { id: "R-00044", modality: "MRI", region: "brain", finding_code: "NORMAL" },
];

registry.set("radiologysafe-nz", {
  passport_id: nextPassportId(),
  id: "radiologysafe-nz",
  dataset_name: "RadiologySafe NZ",
  owner: "Southern Imaging Consortium",
  consent_basis: "Research and service-improvement consent recorded",
  permitted_use: "NLP training, evaluation, RAG",
  prohibited_use: "re-identification, resale, automated clinical decisions",
  integrity_hash: crypto.createHash("sha256").update(JSON.stringify(seedRecords)).digest("hex"),
  quality: { completeness_pct: 100, duplicate_count: 0, rows: seedRecords.length, cols: 4 },
  licence: { retrieval_price_nzd: 0.08, bulk_price_nzd: 31000 },
  registered_at: new Date().toISOString(),
  records: seedRecords,
  records_are_synthetic: false,
  ledger: newLedger(),
});

// issued licence tokens (§7.2): token -> { type, dataset_id, uses_left }
const tokens = new Map();

// ---------------------------------------------------------------
// x402-style headers — the header shape Cloudflare's Monetization Gateway
// uses on top of Coinbase's x402 spec: a base64 JSON payment challenge on
// the 402, and a base64 JSON settlement receipt on the paid response.
// Sent alongside the plain JSON body so the handshake stays readable in a
// browser while still matching the real protocol under DevTools > Network.
// ---------------------------------------------------------------
const DEMO_PAY_TO = "0xDEM0000000000000000000000000000000000A";

function toAtomic(nzd) {
  return String(Math.round(nzd * 1_000_000));
}

function buildPaymentRequiredHeader(dataset) {
  const payload = {
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: "demo-simulated",
        maxAmountRequired: toAtomic(dataset.licence.retrieval_price_nzd),
        resource: `/gateway/${dataset.id}`,
        description: "Pay per single record retrieval — for RAG / agentic use",
        mimeType: "application/json",
        payTo: DEMO_PAY_TO,
        maxTimeoutSeconds: 60,
        asset: "NZDC",
        extra: { type: "retrieval", price_nzd: dataset.licence.retrieval_price_nzd },
      },
      {
        scheme: "exact",
        network: "demo-simulated",
        maxAmountRequired: toAtomic(dataset.licence.bulk_price_nzd),
        resource: `/gateway/${dataset.id}`,
        description: "Annual bulk licence — for model training",
        mimeType: "application/json",
        payTo: DEMO_PAY_TO,
        maxTimeoutSeconds: 60,
        asset: "NZDC",
        extra: { type: "bulk", price_nzd: dataset.licence.bulk_price_nzd },
      },
    ],
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

function buildPaymentResponseHeader({ type, amountNZD }) {
  const payload = {
    success: true,
    network: "demo-simulated",
    transaction: `sim_${crypto.randomBytes(8).toString("hex")}`,
    payer: "demo-agent",
    asset: "NZDC",
    settledAmount: toAtomic(amountNZD),
    licenceType: type,
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

// Browsers cannot read custom response headers cross-origin-safely unless
// they are exposed; same-origin here, but this keeps the seller app working
// if it is ever served from a different port during development.
app.use((req, res, next) => {
  res.set("Access-Control-Expose-Headers", "PAYMENT-REQUIRED, PAYMENT-RESPONSE");
  next();
});

function readToken(req) {
  return req.headers["payment-signature"] || req.headers["x-license-token"] || req.query.token;
}

// ---------------------------------------------------------------
// Rate-limit guard (R9 / BR3) — MUST be registered before the route handler
// below, since Express runs routes in registration order and a route that
// already sent a response never reaches middleware added after it.
// Caps retrieval-tier tokens so the full dataset cannot be drained one cheap
// record at a time instead of buying the bulk licence.
// ---------------------------------------------------------------
const rateWindows = new Map(); // token -> [timestamps]
app.get("/gateway/:datasetId", (req, res, next) => {
  const tok = readToken(req);
  if (!tok) return next(); // no token yet -> let the 402 handler below respond
  const now = Date.now();
  const windowMs = 10_000;
  const maxPerWindow = 5;
  const arr = (rateWindows.get(tok) || []).filter((t) => now - t < windowMs);
  if (arr.length >= maxPerWindow) {
    return res.status(429).json({
      error: "rate limit exceeded",
      note: "Retrieval-tier tokens are capped to prevent using per-record pricing to drain the full dataset — bulk access requires a bulk licence.",
    });
  }
  arr.push(now);
  rateWindows.set(tok, arr);
  next();
});

// ---------------------------------------------------------------
// GET /gateway/:datasetId
// No token   -> 402 + machine-readable licence terms (R5)
// Retrieval  -> exactly ONE record, metered (R7 / BR1 / NFR5)
// Bulk       -> full sample set, once (R8 / BR2)
// ---------------------------------------------------------------
app.get("/gateway/:datasetId", (req, res) => {
  const dataset = registry.get(req.params.datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown dataset" });

  const presented = readToken(req);

  if (!presented) {
    res.set("PAYMENT-REQUIRED", buildPaymentRequiredHeader(dataset));
    return res.status(402).json({
      error: "Payment Required",
      dataset: {
        id: dataset.id,
        name: dataset.dataset_name,
        passport_id: dataset.passport_id,
        passport_hash: dataset.integrity_hash,
      },
      licence_options: [
        {
          type: "retrieval",
          description: "Pay per single record retrieval — for RAG / agentic use",
          price_nzd: dataset.licence.retrieval_price_nzd,
          pay_endpoint: `/gateway/${dataset.id}/pay?type=retrieval`,
        },
        {
          type: "bulk",
          description: "Annual bulk licence — for model training",
          price_nzd: dataset.licence.bulk_price_nzd,
          pay_endpoint: `/gateway/${dataset.id}/pay?type=bulk`,
        },
      ],
      permitted_use: dataset.permitted_use,
      prohibited_use: dataset.prohibited_use,
      note: "This is a real HTTP 402 response with a machine-readable licence, modelled on the same status code Cloudflare uses for Pay Per Crawl.",
    });
  }

  const tok = tokens.get(presented);
  if (!tok || tok.dataset_id !== dataset.id || tok.uses_left <= 0) {
    return res.status(403).json({ error: "invalid, expired, or exhausted token" });
  }

  if (tok.type === "retrieval") {
    const price = dataset.licence.retrieval_price_nzd;
    tok.uses_left -= 1;
    dataset.ledger.retrievalCount += 1;
    dataset.ledger.royaltyBalanceNZD = +(dataset.ledger.royaltyBalanceNZD + price).toFixed(2);
    logEvent(dataset, { event: "retrieval", amount_nzd: price, token_type: "retrieval" });
    const record = dataset.records[Math.floor(Math.random() * dataset.records.length)];
    res.set("PAYMENT-RESPONSE", buildPaymentResponseHeader({ type: "retrieval", amountNZD: price }));
    return res.status(200).json({
      record,
      licence: "retrieval",
      royalty_charged_nzd: price,
      records_are_synthetic: dataset.records_are_synthetic,
    });
  }

  if (tok.type === "bulk") {
    const price = dataset.licence.bulk_price_nzd;
    tok.uses_left = 0; // single-use full-set grant
    dataset.ledger.royaltyBalanceNZD = +(dataset.ledger.royaltyBalanceNZD + price).toFixed(2);
    logEvent(dataset, { event: "bulk_licence", amount_nzd: price, token_type: "bulk" });
    res.set("PAYMENT-RESPONSE", buildPaymentResponseHeader({ type: "bulk", amountNZD: price }));
    return res.status(200).json({
      records: dataset.records,
      licence: "bulk_annual",
      royalty_charged_nzd: price,
      records_are_synthetic: dataset.records_are_synthetic,
    });
  }

  return res.status(500).json({ error: "unknown token type" });
});

// ---------------------------------------------------------------
// /gateway/:datasetId/pay?type=retrieval|bulk (R6)
// Simulates settlement and issues a licence token. Money is fake; token
// issuance, metering and rate limiting are real.
// ---------------------------------------------------------------
function handlePay(req, res) {
  const dataset = registry.get(req.params.datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown dataset" });

  const type = req.query.type === "bulk" ? "bulk" : "retrieval";
  const token = crypto.randomBytes(12).toString("hex");
  tokens.set(token, { type, dataset_id: dataset.id, uses_left: type === "bulk" ? 1 : 1000 });

  res.status(200).json({
    token,
    type,
    price_nzd: type === "bulk" ? dataset.licence.bulk_price_nzd : dataset.licence.retrieval_price_nzd,
    redeem_url: `/gateway/${dataset.id}?token=${token}`,
    note: "Simulated settlement. In production this would confirm a real payment (e.g. via x402/stablecoin or a card processor) before issuing the token.",
  });
}

// POST is the real API shape; the GET alias exists so the purchase step can
// also be triggered by clicking a plain link during a browser demo.
app.post("/gateway/:datasetId/pay", handlePay);
app.get("/gateway/:datasetId/pay", handlePay);

// ---------------------------------------------------------------
// GET /gateway/:datasetId/dashboard (R10)
// ---------------------------------------------------------------
app.get("/gateway/:datasetId/dashboard", (req, res) => {
  const dataset = registry.get(req.params.datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown dataset" });

  let activeTokens = 0;
  tokens.forEach((t) => {
    if (t.dataset_id === dataset.id && t.uses_left > 0) activeTokens += 1;
  });

  res.json({
    dataset: dataset.dataset_name,
    dataset_id: dataset.id,
    passport_id: dataset.passport_id,
    retrieval_price_nzd: dataset.licence.retrieval_price_nzd,
    royaltyBalanceNZD: dataset.ledger.royaltyBalanceNZD,
    retrievalCount: dataset.ledger.retrievalCount,
    activeTokens,
    activityLog: dataset.ledger.activityLog.slice(0, 10),
  });
});

// ---------------------------------------------------------------
// Passport registry API — what the seller-side app registers into (R3)
// ---------------------------------------------------------------
function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

// The raw file never leaves the browser (NFR1), so a dataset registered from
// the UI has no real rows to serve. The gateway serves records synthesised
// from the column names alone, flagged so the UI can label them as such.
function synthesiseRecords(columns) {
  const cols = columns.length ? columns : ["field_a", "field_b"];
  return [1, 2, 3].map((n) => {
    const record = { id: `SYN-${String(n).padStart(5, "0")}` };
    cols.slice(0, 8).forEach((col, i) => {
      record[slugify(col) || `column_${i + 1}`] = `sample_value_${n}`;
    });
    return record;
  });
}

app.post("/api/datasets", (req, res) => {
  const b = req.body || {};
  const name = typeof b.dataset_name === "string" ? b.dataset_name.trim() : "";
  const owner = typeof b.owner === "string" ? b.owner.trim() : "";
  const hash = typeof b.integrity_hash === "string" ? b.integrity_hash.trim() : "";

  if (!name || !owner) return res.status(400).json({ error: "dataset_name and owner are required" });
  if (!/^[a-f0-9]{64}$/i.test(hash)) return res.status(400).json({ error: "integrity_hash must be a SHA-256 hex digest" });

  const retrievalPrice = Number(b.retrieval_price_nzd);
  const bulkPrice = Number(b.bulk_price_nzd);
  if (!Number.isFinite(retrievalPrice) || retrievalPrice < 0) return res.status(400).json({ error: "retrieval_price_nzd must be a non-negative number" });
  if (!Number.isFinite(bulkPrice) || bulkPrice < 0) return res.status(400).json({ error: "bulk_price_nzd must be a non-negative number" });

  const columns = Array.isArray(b.columns) ? b.columns.filter((c) => typeof c === "string").slice(0, 32) : [];
  const id = `${slugify(name) || "dataset"}-${hash.slice(0, 6)}`;

  const dataset = {
    passport_id: nextPassportId(),
    id,
    dataset_name: name,
    owner,
    consent_basis: typeof b.consent_basis === "string" ? b.consent_basis.slice(0, 300) : "",
    permitted_use: typeof b.permitted_use === "string" ? b.permitted_use.slice(0, 300) : "",
    prohibited_use: typeof b.prohibited_use === "string" ? b.prohibited_use.slice(0, 300) : "",
    integrity_hash: hash.toLowerCase(),
    quality: {
      completeness_pct: Number(b.completeness_pct) || 0,
      duplicate_count: Number(b.duplicate_count) || 0,
      rows: Number(b.rows) || 0,
      cols: Number(b.cols) || columns.length,
    },
    licence: { retrieval_price_nzd: retrievalPrice, bulk_price_nzd: bulkPrice },
    registered_at: new Date().toISOString(),
    records: synthesiseRecords(columns),
    records_are_synthetic: true,
    ledger: newLedger(),
  };

  registry.set(id, dataset);
  res.status(201).json(publicPassport(dataset));
});

function publicPassport(dataset) {
  const { ledger, records, ...passport } = dataset;
  return { ...passport, gateway_url: `/gateway/${dataset.id}` };
}

app.get("/api/datasets", (req, res) => {
  res.json([...registry.values()].map(publicPassport));
});

app.get("/api/datasets/:datasetId", (req, res) => {
  const dataset = registry.get(req.params.datasetId);
  if (!dataset) return res.status(404).json({ error: "unknown dataset" });
  res.json(publicPassport(dataset));
});

// The seller app is a single-page app served under /app
app.get(/^\/app(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(__dirname, "public", "app", "index.html"));
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`\nDataToll Gateway running at http://localhost:${PORT}`);
  console.log(`Seller app:        http://localhost:${PORT}/app/`);
  console.log(`Protocol demo:     http://localhost:${PORT}/demo.html`);
  console.log(`Pre-registered:    RadiologySafe NZ (radiologysafe-nz)\n`);
  console.log(`Try: curl http://localhost:${PORT}/gateway/radiologysafe-nz\n`);
});
