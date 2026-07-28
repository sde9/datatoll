import { useEffect, useState } from "react";
import Register from "./pages/Register.jsx";
import Checks from "./pages/Checks.jsx";
import Passport from "./pages/Passport.jsx";
import Dashboard from "./pages/Dashboard.jsx";

const STEPS = [
  { id: "register", n: 1, label: "Dataset details", hint: "Describe what you are licensing" },
  { id: "checks", n: 2, label: "Integrity & quality", hint: "Hash and profile the file", blocked: "Choose a file first" },
  { id: "passport", n: 3, label: "Passport", hint: "The record buyers read" },
  { id: "dashboard", n: 4, label: "Royalties", hint: "What the dataset earns" },
];

const EMPTY_FORM = {
  dataset_name: "",
  owner: "",
  consent_basis: [],
  permitted_use: [],
  prohibited_use: [],
  bulk_price_nzd: "",
  term_months: 12,
};

export default function App() {
  const [step, setStep] = useState("register");
  const [form, setForm] = useState(EMPTY_FORM);
  const [file, setFile] = useState(null);
  const [csvText, setCsvText] = useState("");
  const [issued, setIssued] = useState(null); // { dataset_id, passport }
  const [existing, setExisting] = useState(null); // a dataset already on the gateway

  // Survive a page refresh: if the gateway already holds a dataset, the passport
  // and royalty screens stay usable instead of locking the owner out of them.
  useEffect(() => {
    fetch("/api/datasets")
      .then((r) => r.json())
      .then((c) => {
        if (!c.latest) return;
        setExisting(c.latest);
      })
      .catch(() => {});
  }, []);

  const activeDatasetId = issued?.dataset_id || existing;

  function enabled(id) {
    if (id === "register") return true;
    if (id === "checks") return Boolean(file);
    return Boolean(activeDatasetId); // passport and royalties need a live dataset
  }

  function go(id) {
    if (enabled(id)) setStep(id);
  }

  async function openPassport() {
    // Reached after a refresh: pull the passport the gateway already holds.
    if (issued || !existing) return;
    try {
      const res = await fetch(`/api/datasets/${existing}`);
      if (!res.ok) return;
      const body = await res.json();
      setIssued({ dataset_id: body.dataset_id, passport: body.passport });
    } catch {
      /* the passport screen will show what it can */
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <span className="mark">◈</span>
          DataToll <small>data owner console</small>
        </div>
        <span className="live-pill">Hashing and profiling run in your browser</span>
      </header>

      <div className="wrap">
        <h1>Every access licensed. Every owner rewarded.</h1>
        <p className="lede">
          Register a dataset, get a verifiable passport, and let AI systems licence it
          through a paid handshake instead of a download link.
        </p>

        <nav className="steptabs">
          {STEPS.map((s) => (
            <button
              key={s.id}
              className={"steptab" + (s.id === step ? " current" : "")}
              disabled={!enabled(s.id)}
              onClick={() => {
                if (s.id === "passport") openPassport();
                go(s.id);
              }}
              title={enabled(s.id) ? s.hint : s.blocked || "Needs an active dataset"}
            >
              <span className="num">{s.n}</span>
              <span className="txt">
                <span className="lbl">{s.label}</span>
                <span className="hint">
                  {enabled(s.id) ? s.hint : s.blocked || "Needs an active dataset"}
                </span>
              </span>
            </button>
          ))}
        </nav>

        {step === "register" && (
          <Register
            form={form}
            setForm={setForm}
            file={file}
            setFile={setFile}
            setCsvText={setCsvText}
            onNext={() => setStep("checks")}
          />
        )}
        {step === "checks" && (
          <Checks
            form={form}
            file={file}
            csvText={csvText}
            onIssued={(payload) => {
              setIssued(payload);
              setExisting(payload.dataset_id);
              setStep("passport");
            }}
            onBack={() => setStep("register")}
          />
        )}
        {step === "passport" && issued && (
          <Passport issued={issued} onNext={() => setStep("dashboard")} />
        )}
        {step === "passport" && !issued && (
          <div className="card"><div className="empty">Loading the passport…</div></div>
        )}
        {step === "dashboard" && <Dashboard datasetId={activeDatasetId} />}

        <p className="foot">
          Payment settlement is simulated. The integrity hash, the profiling above, the
          402 handshake, certificate signing, licence expiry and the event stream are real.
        </p>
      </div>
    </>
  );
}
