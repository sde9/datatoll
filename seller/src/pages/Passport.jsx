import { useRef, useState } from "react";
import { sha256File } from "../lib/crypto.js";

const money = (n) => `NZ$${Number(n).toLocaleString("en-NZ")}`;

/** Step 3 — the issued passport, plus the re-verification control. */
export default function Passport({ issued, onNext }) {
  const { dataset_id, passport } = issued;
  const q = passport.quality;

  const verifyInput = useRef(null);
  const [checking, setChecking] = useState(false);
  const [verdict, setVerdict] = useState(null);

  async function verify(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setChecking(true);
    setVerdict(null);
    try {
      const hash = await sha256File(file);
      const res = await fetch("/api/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dataset_id, hash }),
      });
      const body = await res.json();
      setVerdict({ ...body, hash, name: file.name });
    } catch (err) {
      setVerdict({ error: err.message });
    } finally {
      setChecking(false);
      e.target.value = ""; // allow re-selecting the same file
    }
  }

  return (
    <>
      <div className="passport">
        <span className="verified">✓ VERIFIED</span>
        <div className="eyebrow">DATASET PASSPORT</div>
        <h2>{passport.dataset_name}</h2>

        <div className="pgrid">
          <div>
            <div className="k">Passport ID</div>
            <div className="v">{passport.passport_id}</div>
          </div>
          <div>
            <div className="k">Owner</div>
            <div className="v">{passport.owner}</div>
          </div>
          <div className="span2">
            <div className="k">Consent basis</div>
            <div className="v">{passport.consent_basis}</div>
          </div>
          <div className="span2">
            <div className="k">Permitted use</div>
            <div className="v">{passport.permitted_use}</div>
          </div>
          <div className="span2">
            <div className="k">Prohibited use</div>
            <div className="v">{passport.prohibited_use}</div>
          </div>
          <div>
            <div className="k">Bulk licence</div>
            <div className="v">{money(passport.licence.bulk_price_nzd)}</div>
          </div>
          <div>
            <div className="k">Term</div>
            <div className="v">{passport.licence.term_months} months</div>
          </div>
        </div>

        <div className="hashline">{passport.integrity_hash}</div>
      </div>

      <div className="card">
        <h2>Quality, as disclosed to buyers</h2>
        <p className="lede">
          These figures travel with the 402 response, so an AI client sees the corpus
          defects <em>before</em> it decides to pay.
        </p>
        <table className="q">
          <tbody>
            <tr><td>Records</td><td>{q.row_count}</td></tr>
            <tr><td>Completeness</td><td>{q.completeness_pct}%</td></tr>
            <tr><td>Duplicate rows</td><td>{q.duplicate_rows}</td></tr>
            <tr><td>Class balance</td><td>{q.class_balance_note}</td></tr>
            <tr><td>Site concentration</td><td>{q.site_concentration_note}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Verify a file against this passport</h2>
        <p className="lede">
          Anyone holding a copy can re-hash it in their own browser and check it against
          the registered fingerprint. Pick an altered copy to see a mismatch.
        </p>
        <div className="drop" onClick={() => verifyInput.current?.click()}>
          <div className="big">{checking ? "Hashing…" : "Choose a file to verify"}</div>
          <div className="sub">Hashed locally, then compared against the passport</div>
          <input ref={verifyInput} type="file" className="hidden" onChange={verify} />
        </div>

        {verdict?.error && <div className="notice bad" style={{ marginTop: 14 }}>{verdict.error}</div>}
        {verdict && !verdict.error && (
          <div className={"notice " + (verdict.match ? "" : "bad")} style={{ marginTop: 14 }}>
            <b>{verdict.match ? "Match." : "Mismatch."}</b>{" "}
            {verdict.match
              ? `${verdict.name} is byte-identical to the registered dataset.`
              : `${verdict.name} differs from the registered dataset — it has been altered since registration.`}
            <div className="mono" style={{ marginTop: 6 }}>computed&nbsp;&nbsp;{verdict.hash}</div>
            <div className="mono">registered&nbsp;{verdict.registered_hash}</div>
          </div>
        )}
      </div>

      <div className="actions">
        <button className="primary go" onClick={onNext}>Open the royalty dashboard →</button>
      </div>
    </>
  );
}
