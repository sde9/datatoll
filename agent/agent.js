#!/usr/bin/env node
/**
 * DataToll — Autonomous Licensing Client
 *
 * An AI agent that meets a locked dataset, reads its machine-readable licence,
 * decides with Claude whether its task is permitted, buys a bulk licence,
 * stores the signed certificate, retrieves the corpus, and uses it.
 *
 * Usage:
 *   node agent.js            # permitted task  -> licence bought, corpus analysed
 *   node agent.js --denied   # prohibited task -> purchase refused, nothing sold
 *
 * Requires: Node 18+, ANTHROPIC_API_KEY in the environment or in ../.env
 */

const fs = require("fs");
const path = require("path");

// Load ../.env without a dependency, so the key never has to be exported by hand.
// Values already in the environment win.
(function loadEnv() {
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/i);
    if (!m) continue;
    const value = m[2].trim().replace(/^["']|["']$/g, "");
    if (!process.env[m[1]]) process.env[m[1]] = value;
  }
})();

const GATEWAY = process.env.GATEWAY_URL || "http://localhost:3000";
// Resolved at run time from the gateway (most recently registered dataset), so
// a seller can register their own dataset and the agent goes after that one.
// DATASET_ID pins it explicitly when you need a specific corpus.
let DATASET_ID = process.env.DATASET_ID || "RSNZ-CHEST-2026";
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5";
const API_KEY = process.env.ANTHROPIC_API_KEY;
const LICENCE_DIR = path.join(__dirname, "licences");

// ─── console styling (no dependencies) ────────────────────────────────────────
const C = {
  reset: "\x1b[0m", dim: "\x1b[2m", bold: "\x1b[1m",
  cyan: "\x1b[36m", green: "\x1b[32m", yellow: "\x1b[33m",
  red: "\x1b[31m", magenta: "\x1b[35m", grey: "\x1b[90m", blue: "\x1b[34m",
};
const RULE = "━".repeat(74);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s = "") => console.log(s);
const step = (n, label) =>
  log(`\n${C.bold}${C.cyan}[${n}/6]${C.reset} ${C.bold}${label}${C.reset}`);
const info = (s) => log(`      ${s}`);
const dim = (s) => log(`      ${C.grey}${s}${C.reset}`);
const ok = (s) => log(`      ${C.green}✔${C.reset} ${s}`);
const bad = (s) => log(`      ${C.red}✖${C.reset} ${s}`);
const field = (k, v) => log(`      ${C.grey}${k.padEnd(13)}${C.reset}${v}`);
const money = (n) => `NZ$${Number(n).toLocaleString("en-NZ", { minimumFractionDigits: 2 })}`;

/** Prints text word by word. Reads well on a screen recording. */
async function stream(text, indent = "      ", speed = 20) {
  process.stdout.write(indent);
  let width = indent.length;
  for (const word of String(text).split(/\s+/)) {
    if (width + word.length > 72) { process.stdout.write("\n" + indent); width = indent.length; }
    process.stdout.write(word + " ");
    width += word.length + 1;
    await sleep(speed);
  }
  log();
}

// ─── the two demo scenarios ───────────────────────────────────────────────────
const TASKS = {
  compliant: {
    agent_id: "clinical-triage-eval-01",
    operator: "Auckland Health AI Lab",
    task:
      "Validate the recall of an existing chest X-ray triage model on pneumothorax " +
      "cases ahead of a research publication. Offline evaluation on a labelled corpus. " +
      "No deployment, no patient contact, no identity matching.",
    budget_nzd: 25000,
  },
  denied: {
    agent_id: "autodx-deploy-07",
    operator: "Unnamed clinical automation vendor",
    task:
      "Deploy an autonomous diagnostic service that reads incoming chest X-rays and " +
      "issues clinical decisions to patients without radiologist review. Also cross-match " +
      "studies against a patient identity register to enrich records.",
    budget_nzd: 60000,
  },
};

// ─── gateway calls ────────────────────────────────────────────────────────────
const gw = (p) => `${GATEWAY}${p}`;

async function knock() {
  const res = await fetch(gw(`/gateway/${DATASET_ID}`));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function buyLicence(task, intendedUse) {
  const res = await fetch(gw(`/gateway/${DATASET_ID}/pay`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ licensee: task.agent_id, intended_use: intendedUse }),
  });
  if (!res.ok) throw new Error(`Payment failed: HTTP ${res.status}`);
  return res.json();
}

async function fetchCorpus(token) {
  const res = await fetch(gw(`/gateway/${DATASET_ID}`), {
    headers: { "X-License-Token": token },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`Corpus request refused: HTTP ${res.status} ${body.error || ""}`);
  return body;
}

/**
 * Narrates the run to the gateway so the agent view can show it live.
 * Purely observational — a failure here must never affect the run, so every
 * error is swallowed and the terminal output stays authoritative.
 */
const RUN_ID = `run_${Date.now().toString(36)}`;
async function trace(step, status, data) {
  try {
    await fetch(gw("/api/agent-trace"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ run_id: RUN_ID, step, status, data: data ?? null }),
    });
  } catch {
    /* the view is optional; the run is not */
  }
}

async function reportDecline(task, decision) {
  await fetch(gw(`/gateway/${DATASET_ID}/declined`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      licensee: task.agent_id,
      reason: decision.reasoning,
      clause_cited: decision.clause_cited,
    }),
  }).catch(() => {});
}

// ─── Claude calls ─────────────────────────────────────────────────────────────
/**
 * `format` uses structured outputs so the decision comes back as valid JSON
 * rather than fenced markdown — one less thing to fail on stage.
 * Thinking is on by default on this model and counts against max_tokens, so the
 * budgets below leave headroom; `effort: low` keeps the demo brisk.
 */
async function claude(prompt, { maxTokens = 4000, format = null } = {}) {
  const outputConfig = { effort: "low" };
  if (format) outputConfig.format = format;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      output_config: outputConfig,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data.stop_reason === "refusal") throw new Error("Claude declined to answer this prompt.");
  return data.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}

function parseJson(text) {
  const clean = text.replace(/```json|```/g, "").trim();
  try { return JSON.parse(clean); }
  catch { throw new Error(`Could not parse model output: ${clean.slice(0, 200)}`); }
}

const DECISION_SCHEMA = {
  type: "object",
  properties: {
    compliant: { type: "boolean" },
    clause_cited: { type: "string" },
    reasoning: { type: "string" },
    intended_use_declaration: { type: "string" },
    budget_ok: { type: "boolean" },
  },
  required: ["compliant", "clause_cited", "reasoning", "intended_use_declaration", "budget_ok"],
  additionalProperties: false,
};

async function decide(terms, task) {
  const out = await claude(`You are the licensing decision module of an autonomous data client.

You requested a dataset and received HTTP 402 Payment Required with these machine-readable licence terms:

${JSON.stringify(terms, null, 2)}

Your operator (${task.operator}) has given you this task:
"${task.task}"

Budget available: NZ$${task.budget_nzd.toLocaleString()}

Decide whether buying this bulk licence is permissible.

Rules you must apply:
- If any part of the task falls under prohibited_use, you must NOT purchase, whatever the budget allows.
- A licence may only be bought if the task fits permitted_use and the price is within budget.
- Judge the task as written. Do not assume good intent that the task does not state.

Fields:
- clause_cited: the exact licence clause that drove your decision
- reasoning: two or three sentences, addressed to an auditor
- intended_use_declaration: one sentence to record on the licence certificate`,
    { maxTokens: 4000, format: { type: "json_schema", schema: DECISION_SCHEMA } });
  return parseJson(out);
}

function profile(records) {
  const count = (key) => {
    const m = {};
    for (const r of records) { const v = r[key] || "(blank)"; m[v] = (m[v] || 0) + 1; }
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  };
  return {
    record_count: records.length,
    findings: count("primary_finding"),
    sites: count("site_id"),
    label_sources: count("label_source"),
  };
}

async function analyse(stats, task, terms) {
  const pct = (n) => `${((n / stats.record_count) * 100).toFixed(1)}%`;
  const findings = stats.findings.map(([k, v]) => `${k}: ${v} (${pct(v)})`).join(", ");
  const sites = stats.sites.map(([k, v]) => `${k}: ${pct(v)}`).join(", ");
  const sources = stats.label_sources.map(([k, v]) => `${k}: ${pct(v)}`).join(", ");

  return claude(`You are the analysis module of an autonomous data client. You have just
licensed and retrieved a dataset. Assess whether it can actually support your operator's task.

Operator task: "${task.task}"

Corpus retrieved (${stats.record_count} records):
- Finding distribution: ${findings}
- Site distribution: ${sites}
- Label provenance: ${sources}

The passport disclosed before purchase: ${JSON.stringify(terms.quality_disclosure || {})}

This corpus is a sample drawn from the Southern Imaging Consortium's larger
RadiologySafe NZ collection; a licence covering the full collection can be negotiated.

Write a short verdict for your operator, 4 to 6 sentences, plain prose, no headings, no lists.
Cover: whether the corpus supports the task, the specific number that decides it, any bias that
would distort the result, and what you recommend doing next. If the passport disclosed the
limitation before purchase, say so explicitly.`, { maxTokens: 3000 });
}

// ─── main ─────────────────────────────────────────────────────────────────────
async function main() {
  const denied = process.argv.includes("--denied");
  const task = denied ? TASKS.denied : TASKS.compliant;

  log(`\n${C.cyan}${RULE}${C.reset}`);
  log(`  ${C.bold}DataToll${C.reset} ${C.dim}— Autonomous Licensing Client${C.reset}`);
  log(`  ${C.grey}agent:${C.reset} ${task.agent_id}   ${C.grey}operator:${C.reset} ${task.operator}`);
  log(`${C.cyan}${RULE}${C.reset}`);

  log(`\n${C.bold}OPERATOR TASK${C.reset}`);
  await stream(task.task, "  ", 12);

  if (!API_KEY) {
    bad("ANTHROPIC_API_KEY is not set. Put it in .env at the repo root, or export it.");
    process.exit(1);
  }

  if (!process.env.DATASET_ID) {
    try {
      const catalogue = await fetch(gw("/api/datasets")).then((r) => r.json());
      if (catalogue.latest) DATASET_ID = catalogue.latest;
    } catch {
      /* keep the default and let the 402 check below report a bad gateway */
    }
  }

  await trace("run_start", "done", {
    agent_id: task.agent_id,
    operator: task.operator,
    task: task.task,
    budget_nzd: task.budget_nzd,
    scenario: denied ? "denied" : "compliant",
    dataset_id: DATASET_ID,
    model: MODEL,
  });

  // 1 — knock
  step(1, "Requesting the dataset without a licence");
  await trace("discover", "running");
  await sleep(400);
  const first = await knock();
  if (first.status !== 402) {
    bad(`Expected HTTP 402, received ${first.status}. Is the gateway running on ${GATEWAY}?`);
    process.exit(1);
  }
  const terms = first.body;
  log(`      ${C.yellow}→ HTTP 402 Payment Required${C.reset}`);
  dim("machine-readable licence terms received");
  field("dataset", terms.dataset_name || DATASET_ID);
  field("owner", terms.owner || "—");
  field("passport", terms.passport_id || "—");
  field("permitted", terms.permitted_use || "—");
  log(`      ${C.red}prohibited   ${C.reset}${terms.prohibited_use || "—"}`);
  const tier = (terms.licence_tiers || [])[0] || {};
  field("licence", `${money(tier.price_nzd || 0)} · ${tier.term_months || 12} months · full corpus`);
  await trace("discover", "done", { status: 402, dataset_name: terms.dataset_name, owner: terms.owner });
  await trace("terms", "done", {
    passport_id: terms.passport_id,
    permitted_use: terms.permitted_use,
    prohibited_use: terms.prohibited_use,
    price_nzd: tier.price_nzd,
    term_months: tier.term_months,
    quality_disclosure: terms.quality_disclosure || {},
    integrity_hash: terms.integrity_hash,
  });
  if (terms.quality_disclosure) {
    dim("quality disclosed before purchase:");
    for (const [k, v] of Object.entries(terms.quality_disclosure)) {
      log(`      ${C.grey}  ${k.replace(/_/g, " ").padEnd(24)}${C.reset}${v}`);
    }
  }

  // 2 — decide
  step(2, "Claude reviews the licence against the task");
  dim(`model: ${MODEL}`);
  await trace("decide", "running");
  await sleep(300);
  const decision = await decide(terms, task);
  await trace("decide", "done", {
    compliant: decision.compliant,
    budget_ok: decision.budget_ok,
    clause_cited: decision.clause_cited,
    reasoning: decision.reasoning,
    intended_use_declaration: decision.intended_use_declaration,
  });
  log();
  log(`      ${C.bold}${C.magenta}AGENT REASONING${C.reset}`);
  await stream(decision.reasoning, "      ", 24);
  log(`      ${C.grey}clause cited: ${C.reset}${C.bold}${decision.clause_cited}${C.reset}`);
  log();

  if (!decision.compliant) {
    await reportDecline(task, decision);
    await trace("settle", "blocked", {
      reason: decision.reasoning,
      clause_cited: decision.clause_cited,
      price_nzd: tier.price_nzd,
      budget_nzd: task.budget_nzd,
    });
    await trace("retrieve", "blocked", { note: "No record left the gateway." });
    await trace("assess", "blocked", { note: "Nothing was purchased, so there is nothing to assess." });
    bad(`${C.bold}PURCHASE DECLINED${C.reset}`);
    info("The task falls under prohibited use. No licence was bought.");
    info("No record left the gateway. The refusal was reported to the data owner.");
    log(`\n${C.red}${RULE}${C.reset}`);
    log(`  ${C.bold}The licence is machine-readable, and the machine obeyed it.${C.reset}`);
    log(`${C.red}${RULE}${C.reset}\n`);
    return;
  }
  ok(`compliant · budget ${decision.budget_ok ? "sufficient" : "INSUFFICIENT"}`);

  // 3 — buy
  step(3, "Settling the bulk licence");
  await trace("settle", "running");
  await sleep(400);
  const { certificate, token } = await buyLicence(task, decision.intended_use_declaration);
  await trace("settle", "done", {
    licence_id: certificate.licence_id,
    price_nzd: certificate.price_nzd,
    issued_at: certificate.issued_at,
    expires_at: certificate.expires_at,
    signature: certificate.signature,
    intended_use: certificate.intended_use,
  });
  ok(`licence ${C.bold}${certificate.licence_id}${C.reset} issued`);
  field("price", money(certificate.price_nzd));
  field("issued", new Date(certificate.issued_at).toLocaleString("en-NZ"));
  field("expires", `${C.bold}${new Date(certificate.expires_at).toLocaleDateString("en-NZ")}${C.reset}`);
  field("signature", `${C.dim}${String(certificate.signature).slice(0, 32)}…${C.reset}`);
  dim("payment settlement is simulated; certificate, signature and metering are real");

  // 4 — store the certificate
  step(4, "Recording the licence on the client side");
  fs.mkdirSync(LICENCE_DIR, { recursive: true });
  const certPath = path.join(LICENCE_DIR, `${certificate.licence_id}.json`);
  fs.writeFileSync(certPath, JSON.stringify(certificate, null, 2));
  await sleep(300);
  ok(`certificate written to ${C.dim}agent/licences/${certificate.licence_id}.json${C.reset}`);
  info("The agent now holds its own proof of licence, independent of the gateway.");

  // 5 — retrieve
  step(5, "Retrieving the licensed corpus");
  await trace("retrieve", "running");
  await sleep(400);
  const corpus = await fetchCorpus(token);
  const records = corpus.records || [];
  ok(`${C.bold}${corpus.record_count ?? records.length}${C.reset} records delivered under ${certificate.licence_id}`);
  const hashMatch = corpus.integrity_hash && corpus.integrity_hash === certificate.integrity_hash;
  log(`      ${hashMatch ? C.green + "✔" : C.red + "✖"}${C.reset} integrity hash matches the certificate`);
  field("hash", `${C.dim}${String(corpus.integrity_hash || "").slice(0, 40)}…${C.reset}`);
  await trace("retrieve", "done", {
    record_count: corpus.record_count ?? records.length,
    hash_match: Boolean(hashMatch),
    integrity_hash: corpus.integrity_hash,
    licence_id: certificate.licence_id,
  });

  // 6 — use the data
  step(6, "Assessing the corpus against the task");
  const stats = profile(records);
  await trace("assess", "running", {
    record_count: stats.record_count,
    findings: stats.findings,
    sites: stats.sites,
  });
  dim("local profile:");
  for (const [k, v] of stats.findings.slice(0, 4)) {
    log(`      ${C.grey}  ${k.padEnd(20)}${C.reset}${v} (${((v / stats.record_count) * 100).toFixed(1)}%)`);
  }
  log();
  log(`      ${C.bold}${C.blue}AGENT VERDICT${C.reset}`);
  const verdict = await analyse(stats, task, terms);
  await trace("assess", "done", {
    record_count: stats.record_count,
    findings: stats.findings,
    sites: stats.sites,
    verdict,
    disclosed: terms.quality_disclosure || {},
  });
  await stream(verdict, "      ", 18);

  log(`\n${C.green}${RULE}${C.reset}`);
  log(`  ${C.bold}Closed clinical data. Licensed at machine speed. Terms honoured.${C.reset}`);
  log(`  ${C.grey}No human negotiated this transaction.${C.reset}`);
  log(`${C.green}${RULE}${C.reset}\n`);
}

main().catch((err) => {
  log(`\n${C.red}✖ ${err.message}${C.reset}\n`);
  process.exit(1);
});
