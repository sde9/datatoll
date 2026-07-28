import { useRef } from "react";

/**
 * Step 1 — what the owner is licensing.
 *
 * Nothing is prefilled: the owner brings their own dataset and states their own
 * terms. Consent basis and use terms are pick-lists rather than free text so the
 * licence an agent reads is drawn from a controlled vocabulary — an AI client
 * cannot reason reliably about a clause somebody typed differently each time.
 *
 * The identifiers (dataset_id, passport_id) are deliberately absent — they are
 * derived from the file's own fingerprint on the next screen.
 */

const CONSENT_OPTIONS = [
  "Research agreement with participating providers",
  "Broad consent for secondary research use",
  "Explicit participant consent on file",
  "Ethics committee approval obtained",
  "De-identified under an approved waiver",
];

const PERMITTED_OPTIONS = [
  "model training",
  "model evaluation",
  "research",
  "benchmarking",
  "commercial product development",
];

const PROHIBITED_OPTIONS = [
  "re-identification",
  "resale",
  "autonomous clinical decisions",
  "biometric use",
  "marketing or advertising",
];

function CheckGroup({ title, note, options, selected, onToggle }) {
  return (
    <div className="checkgroup">
      <h3>{title}</h3>
      {note && <p className="grouphint">{note}</p>}
      <div className="checks">
        {options.map((opt) => {
          const on = selected.includes(opt);
          return (
            <label key={opt} className={"chk" + (on ? " on" : "")}>
              <input type="checkbox" checked={on} onChange={() => onToggle(opt)} />
              <span>{opt}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

export default function Register({ form, setForm, file, setFile, setCsvText, onNext }) {
  const fileInput = useRef(null);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const toggle = (key) => (value) => {
    const current = form[key];
    setForm({
      ...form,
      [key]: current.includes(value) ? current.filter((v) => v !== value) : [...current, value],
    });
  };

  async function handleFile(e) {
    const chosen = e.target.files?.[0];
    if (!chosen) return;
    const text = await chosen.text();
    // Set the text first: the next screen keys off the file, and a file without
    // its contents would send it looking for data that has not arrived yet.
    setCsvText(text);
    setFile(chosen);
  }

  const missing = [];
  if (!form.dataset_name.trim()) missing.push("a dataset name");
  if (!form.owner.trim()) missing.push("an owner organisation");
  if (form.consent_basis.length === 0) missing.push("a consent basis");
  if (form.permitted_use.length === 0) missing.push("at least one permitted use");
  if (!file) missing.push("a dataset file");
  const ready = missing.length === 0;

  return (
    <>
      <div className="card">
        <h2>Dataset details</h2>
        <p className="lede">
          These become the machine-readable licence an AI client reads before it can buy.
        </p>

        <div className="field">
          <label>Name</label>
          <input
            value={form.dataset_name}
            onChange={set("dataset_name")}
            placeholder="e.g. De-identified chest imaging studies, 2023–2026"
          />
        </div>

        <div className="field">
          <label>Owner organisation</label>
          <input
            value={form.owner}
            onChange={set("owner")}
            placeholder="Who is licensing this data and receives the royalties"
          />
        </div>

        <CheckGroup
          title="Consent basis"
          note="On what legal footing may this data be licensed?"
          options={CONSENT_OPTIONS}
          selected={form.consent_basis}
          onToggle={toggle("consent_basis")}
        />

        <CheckGroup
          title="Permitted use"
          note="What a buyer is allowed to do with it."
          options={PERMITTED_OPTIONS}
          selected={form.permitted_use}
          onToggle={toggle("permitted_use")}
        />

        <CheckGroup
          title="Prohibited use"
          note="The clauses an agent must refuse to cross, whatever its budget."
          options={PROHIBITED_OPTIONS}
          selected={form.prohibited_use}
          onToggle={toggle("prohibited_use")}
        />
      </div>

      <div className="card">
        <h2>Licence terms</h2>
        <div className="grid2">
          <div className="field">
            <label>Bulk licence price (NZ$)</label>
            <input
              type="number"
              min="0"
              value={form.bulk_price_nzd}
              onChange={set("bulk_price_nzd")}
              placeholder="e.g. 18500"
            />
          </div>
          <div className="field">
            <label>Term (months)</label>
            <input type="number" min="1" value={form.term_months} onChange={set("term_months")} />
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Dataset file</h2>
        <p className="lede">
          The file stays on your machine. The next screen fingerprints and profiles it in
          your browser, and only the profile and the CSV rows are sent to the gateway.
        </p>
        <div className="drop" onClick={() => fileInput.current?.click()}>
          {file ? (
            <>
              <div className="big">{file.name}</div>
              <div className="sub">
                {(file.size / 1024).toFixed(0)} KB · click to choose a different file
              </div>
            </>
          ) : (
            <>
              <div className="big">Choose a CSV</div>
              <div className="sub">Nothing is uploaded when you pick it</div>
            </>
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={handleFile}
          />
        </div>

        <div className="actions">
          <button className="primary" onClick={onNext} disabled={!ready}>
            Run integrity &amp; quality checks →
          </button>
          {!ready && (
            <span style={{ color: "var(--muted)", fontSize: 13 }}>
              Still needs {missing.join(", ")}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
