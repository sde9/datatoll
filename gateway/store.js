/**
 * In-memory state for the gateway (§4).
 *
 * There is exactly one write path: `recordEvent`. Every mutation appends to the
 * dataset's event log and emits on the bus, which is what keeps the operator
 * console, the seller dashboard and the agent looking at the same transaction.
 *
 * State is lost on restart. That is deliberate and rehearsed (§2).
 */

const { EventEmitter } = require("events");
const crypto = require("crypto");

const bus = new EventEmitter();
bus.setMaxListeners(50); // several SSE clients: console + seller app tabs

const state = { datasets: {} };

// Newest-first, shared across datasets, so the console can replay a session.
const globalEvents = [];
const MAX_EVENTS = 200;
const REPLAY_COUNT = 20;

let eventSeq = 0;
let licenceSeq = 0;
let latestId = null;

function registerDataset({ dataset_id, passport, corpus }) {
  // Re-registering an existing dataset updates its passport and corpus but must
  // NOT wipe money already earned: royalties, issued licences and the activity
  // log survive. Otherwise a seller who re-registers mid-demo destroys their own
  // ledger, and every licence sold before that point silently stops working.
  const existing = state.datasets[dataset_id];
  latestId = dataset_id;

  state.datasets[dataset_id] = {
    passport,
    corpus,
    royalty_balance_nzd: existing ? existing.royalty_balance_nzd : 0,
    licences: existing ? existing.licences : [],
    events: existing ? existing.events : [],
  };
  return state.datasets[dataset_id];
}

function getDataset(datasetId) {
  return state.datasets[datasetId];
}

/** The dataset most recently registered — what a fresh agent run should target. */
function latestDatasetId() {
  return latestId;
}

function nextLicenceId() {
  licenceSeq += 1;
  return `LIC-${new Date().getFullYear()}-${String(licenceSeq).padStart(4, "0")}`;
}

/**
 * The only write path for activity. Returns the event record (§4).
 */
function recordEvent(datasetId, { type, actor, summary, amount_nzd = null }) {
  eventSeq += 1;
  const event = {
    id: eventSeq,
    type,
    at: new Date().toISOString(),
    actor,
    summary,
    amount_nzd,
    dataset_id: datasetId,
  };

  const dataset = state.datasets[datasetId];
  if (dataset) {
    dataset.events.unshift(event);
    if (dataset.events.length > MAX_EVENTS) dataset.events.pop();
  }

  globalEvents.unshift(event);
  if (globalEvents.length > MAX_EVENTS) globalEvents.pop();

  bus.emit("event", event);
  return event;
}

function recentEvents(count = REPLAY_COUNT) {
  // Oldest-first so a replaying client can prepend each one as it arrives.
  return globalEvents.slice(0, count).reverse();
}

// ---------------------------------------------------------------
// Agent trace — the reasoning behind a run, for the agent view.
//
// Deliberately a separate channel from the ledger above: `events` is the
// gateway's own record of what was sold, and it must not fill up with a
// client's narration. Only the most recent run is kept.
// ---------------------------------------------------------------
let agentTrace = { run_id: null, meta: null, steps: [] };

function recordAgentTrace(entry) {
  if (entry.step === "run_start") {
    agentTrace = { run_id: entry.run_id, meta: entry.data || null, steps: [] };
  } else {
    if (entry.run_id !== agentTrace.run_id) return entry; // stale run, ignore
    // A step reports `running` then `done`; replace rather than append so the
    // view shows one row per step.
    const at = agentTrace.steps.findIndex((s) => s.step === entry.step);
    if (at >= 0) agentTrace.steps[at] = entry;
    else agentTrace.steps.push(entry);
  }
  bus.emit("agent_trace", entry);
  return entry;
}

function currentAgentTrace() {
  return agentTrace;
}

function addLicence(datasetId, certificate, token) {
  const dataset = state.datasets[datasetId];
  dataset.licences.push({ certificate, token });
  dataset.royalty_balance_nzd += certificate.price_nzd;
  return dataset;
}

function findLicenceByToken(datasetId, token) {
  const dataset = state.datasets[datasetId];
  if (!dataset) return null;
  return dataset.licences.find((l) => l.token === token) || null;
}

function newToken() {
  return `lic_${crypto.randomBytes(16).toString("hex")}`;
}

module.exports = {
  bus,
  state,
  registerDataset,
  getDataset,
  latestDatasetId,
  recordEvent,
  recentEvents,
  addLicence,
  findLicenceByToken,
  nextLicenceId,
  newToken,
  recordAgentTrace,
  currentAgentTrace,
};
