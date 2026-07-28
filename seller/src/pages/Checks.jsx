import { useEffect, useRef, useState } from "react";
import {
  sha256File, parseCsv, profileStructure, profileCompleteness, profileDuplicates,
  profileClassBalance, profileSites, buildQualityNotes, pct, CONDITIONAL_COLUMNS, deriveIds,
} from "../lib/crypto.js";

/** The licence clauses travel as prose, because that is what an agent reads. */
const clause = (values) => (Array.isArray(values) ? values.join(", ") : String(values || ""));

const CHECKS = [
  { id: "hash", name: "Cryptographic fingerprint (SHA-256)" },
  { id: "structure", name: "Structure" },
  { id: "completeness", name: "Completeness" },
  { id: "duplicates", name: "Duplicate rows" },
  { id: "balance", name: "Class balance" },
  { id: "sites", name: "Site concentration" },
];

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Step 2 — every number below is computed in the browser; the file is not uploaded. */
export default function Checks({ form, file, csvText, onIssued, onBack }) {
  const [current, setCurrent] = useState(null);
  const [results, setResults] = useState({});
  const [profile, setProfile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const started = useRef(false);

  useEffect(() => {
    // Reaching this screen without a file is recoverable, not fatal — say so
    // instead of throwing on file.arrayBuffer().
    if (!file || !csvText) return;
    // StrictMode double-invokes effects in dev; run the sequence only once.
    if (started.current) return;
    started.current = true;
    (async () => {
      const collected = {};

      setCurrent("hash");
      await pause(260);
      const hash = await sha256File(file);
      collected.hash = hash;
      setResults((r) => ({ ...r, hash }));

      setCurrent("structure");
      await pause(240);
      const { header, rows } = parseCsv(csvText);
      const structure = profileStructure(header, rows);
      collected.structure = structure;
      setResults((r) => ({ ...r, structure }));

      setCurrent("completeness");
      await pause(240);
      const completeness = profileCompleteness(header, rows);
      collected.completeness = completeness;
      setResults((r) => ({ ...r, completeness }));

      setCurrent("duplicates");
      await pause(240);
      const duplicates = profileDuplicates(header, rows);
      collected.duplicates = duplicates;
      setResults((r) => ({ ...r, duplicates }));

      setCurrent("balance");
      await pause(240);
      const balance = profileClassBalance(rows);
      collected.balance = balance;
      setResults((r) => ({ ...r, balance }));

      setCurrent("sites");
      await pause(240);
      const sites = profileSites(rows);
      collected.sites = sites;
      setResults((r) => ({ ...r, sites }));

      setCurrent(null);
      setProfile({ ...collected, rowCount: structure.rowCount });
    })().catch((e) => setError(e.message));
  }, [file, csvText]);

  const state = (id) => {
    if (results[id] !== undefined) return "done";
    if (current === id) return "running";
    return "pending";
  };

  async function issuePassport() {
    setSubmitting(true);
    setError(null);
    try {
      const notes = buildQualityNotes({
        findings: profile.balance.findings,
        sites: profile.sites.sites,
        regions: profile.sites.regions,
        rowCount: profile.rowCount,
      });

      const { dataset_id, passport_id } = deriveIds({ name: form.dataset_name, hash: profile.hash });

      const passport = {
        passport_id,
        dataset_name: form.dataset_name,
        owner: form.owner,
        consent_basis: clause(form.consent_basis),
        permitted_use: clause(form.permitted_use),
        prohibited_use: clause(form.prohibited_use),
        integrity_hash: profile.hash,
        quality: {
          completeness_pct: profile.completeness.completenessPct,
          duplicate_rows: profile.duplicates.duplicateRows,
          row_count: profile.rowCount,
          class_balance_note: notes.class_balance_note,
          site_concentration_note: notes.site_concentration_note,
        },
        licence: {
          bulk_price_nzd: Number(form.bulk_price_nzd),
          term_months: Number(form.term_months),
        },
        registered_at: new Date().toISOString(),
      };

      let res;
      try {
        res = await fetch("/api/datasets", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dataset_id, passport, corpus_csv: csvText }),
        });
      } catch {
        // The browser reports an unreachable server as a bare "Failed to fetch",
        // which tells the person in front of the screen nothing useful.
        throw new Error(
          "Could not reach the gateway. Start it with `node gateway/server.js` " +
          "(port 3000) and try again — nothing was lost, the profile above is still here."
        );
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Gateway returned HTTP ${res.status}`);
      }
      const registered = await res.json();
      onIssued({ dataset_id: registered.dataset_id, passport, profile });
    } catch (e) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  }

  const r = results;
  const total = profile?.rowCount || r.structure?.rowCount || 0;

  if (!file || !csvText) {
    return (
      <div className="card">
        <h2>Integrity &amp; quality</h2>
        <div className="notice warn">
          No dataset file selected yet. Choose the CSV on the previous step and these
          checks will run against it.
        </div>
        <div className="actions">
          <button className="primary" onClick={onBack}>← Choose a file</button>
        </div>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Integrity &amp; quality</h2>
      <div className="notice">
        <b>Computed in your browser.</b> The file was not uploaded to run any of these
        checks — the hash and the profile below come from the bytes on your own disk.
      </div>

      {CHECKS.map((c) => (
        <div key={c.id} className={`check ${state(c.id)}`}>
          <span className="icon">{state(c.id) === "done" ? "✓" : state(c.id) === "running" ? "•" : ""}</span>
          <div className="body">
            <div className="name">{c.name}</div>

            {c.id === "hash" && r.hash && (
              <div className="result mono">{r.hash}</div>
            )}
            {c.id === "structure" && r.structure && (
              <div className="result">
                <b>{r.structure.rowCount}</b> rows · <b>{r.structure.colCount}</b> columns
              </div>
            )}
            {c.id === "completeness" && r.completeness && (
              <div className="result">
                <b>{r.completeness.completenessPct}%</b> complete —{" "}
                {r.completeness.missingRequired} genuinely missing values.{" "}
                {r.completeness.missingConditional} further blanks sit in{" "}
                {CONDITIONAL_COLUMNS.join(" and ")}, which are legitimately empty when there
                is no finding, so they are excluded from the figure.
              </div>
            )}
            {c.id === "duplicates" && r.duplicates && (
              <div className="result">
                <b>{r.duplicates.duplicateRows}</b> duplicate rows — disclosed, not removed
              </div>
            )}
            {c.id === "balance" && r.balance && (
              <div className="result">
                {r.balance.findings.slice(0, 3).map(([k, v]) => `${k} ${pct(v, total)}%`).join(", ")}
                {r.balance.findings.find(([k]) => k === "pneumothorax") &&
                  ` · pneumothorax ${pct(r.balance.findings.find(([k]) => k === "pneumothorax")[1], total)}%`}
              </div>
            )}
            {c.id === "sites" && r.sites && (
              <div className="result">
                {r.sites.regions.slice(0, 3).map(([k, v]) => `${k} ${pct(v, total)}%`).join(", ")}
              </div>
            )}
          </div>
        </div>
      ))}

      {error && <div className="notice bad" style={{ marginTop: 16 }}>{error}</div>}

      <div className="actions">
        <button className="primary go" onClick={issuePassport} disabled={!profile || submitting}>
          {submitting ? "Registering…" : "Issue passport & open the gateway →"}
        </button>
        <button className="ghost" onClick={onBack}>Back</button>
      </div>
    </div>
  );
}
