import { useEffect, useRef, useState } from "react";

const money = (n) => `NZ$${Number(n).toLocaleString("en-NZ")}`;
const LABEL = {
  dataset_registered: "registered",
  licence_requested: "licence requested",
  payment_settled: "payment settled",
  corpus_delivered: "corpus delivered",
  purchase_declined: "purchase declined",
  integrity_verified: "integrity verified",
};

/**
 * Step 4 — reads the gateway, never its own state.
 *
 * The SSE stream is the trigger, not the data: on any event we re-fetch the
 * dashboard so the numbers here and in the operator console can never drift.
 */
export default function Dashboard({ datasetId }) {
  const [data, setData] = useState(null);
  const [live, setLive] = useState(false);
  const [flash, setFlash] = useState(false);
  const [gone, setGone] = useState(false);
  const [freshIds, setFreshIds] = useState(() => new Set());
  const balanceRef = useRef(null);
  const activeId = useRef(datasetId);

  useEffect(() => {
    let cancelled = false;
    activeId.current = datasetId;

    /**
     * The gateway holds its state in memory, so a restart makes the id this
     * screen was opened with disappear. Re-resolve to whatever the gateway has
     * now rather than sitting on "Connecting…" forever.
     */
    async function resolveId() {
      const res = await fetch("/api/datasets");
      if (!res.ok) return null;
      const catalogue = await res.json();
      return catalogue.latest || null;
    }

    async function refresh(retry = true) {
      try {
        const res = await fetch(`/api/dashboard/${activeId.current}`);
        if (res.status === 404 && retry) {
          const latest = await resolveId();
          if (cancelled) return;
          if (latest && latest !== activeId.current) {
            activeId.current = latest;
            return refresh(false);
          }
          setGone(true);
          return;
        }
        if (!res.ok) return;
        const next = await res.json();
        if (cancelled) return;
        setGone(false);
        setData((prev) => {
          if (balanceRef.current !== null && next.royalty_balance_nzd !== balanceRef.current) {
            setFlash(true);
            setTimeout(() => setFlash(false), 1500);
          }
          balanceRef.current = next.royalty_balance_nzd;
          return next;
        });
      } catch {
        /* gateway momentarily unreachable — the next event will retry */
      }
    }

    refresh();

    const es = new EventSource("/events");
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (e) => {
      let event;
      try {
        event = JSON.parse(e.data);
      } catch {
        return;
      }
      if (event.dataset_id && event.dataset_id !== activeId.current) return;
      setFreshIds((prev) => new Set(prev).add(event.id));
      refresh();
    };

    return () => {
      cancelled = true;
      es.close();
    };
  }, [datasetId]);

  if (gone) {
    return (
      <div className="card">
        <div className="notice warn">
          The gateway no longer holds this dataset. Its state is in memory, so a restart
          clears it — register the dataset again to resume metering.
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="card">
        <div className="empty">Connecting to the gateway…</div>
      </div>
    );
  }

  return (
    <>
      <div className="stats">
        <div className={"stat" + (flash ? " flash" : "")}>
          <div className="k">Royalty balance</div>
          <div className="v money">{money(data.royalty_balance_nzd)}</div>
        </div>
        <div className="stat">
          <div className="k">Active licences</div>
          <div className="v">{data.active_licences}</div>
        </div>
        <div className="stat">
          <div className="k">Declined requests</div>
          <div className="v">{data.declined_requests}</div>
        </div>
      </div>

      <div className="card">
        <h2 style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span>Licences issued</span>
          <span style={{ fontSize: 12, fontWeight: 400, color: live ? "var(--accent)" : "var(--muted)" }}>
            {live ? "● live" : "○ reconnecting"}
          </span>
        </h2>
        {data.licences.length === 0 ? (
          <div className="empty">No licences sold yet. Run the agent and watch this move.</div>
        ) : (
          data.licences.map((l) => (
            <div className="licrow" key={l.licence_id}>
              <span className="id">{l.licence_id}</span>
              <span style={{ flex: 1, color: "var(--muted)" }}>{l.licensee}</span>
              <span style={{ color: "var(--muted)" }}>
                expires {new Date(l.expires_at).toLocaleDateString("en-NZ")}
              </span>
              <span style={{ fontWeight: 700 }}>{money(l.price_nzd)}</span>
            </div>
          ))
        )}
      </div>

      <div className="card">
        <h2>Activity</h2>
        {data.events.length === 0 ? (
          <div className="empty">Nothing yet.</div>
        ) : (
          data.events.map((e) => (
            <div className={"evrow" + (freshIds.has(e.id) ? " new" : "")} key={e.id}>
              <span className="time">
                {new Date(e.at).toLocaleTimeString("en-NZ", { hour12: false })}
              </span>
              <span className={"tag " + e.type}>{LABEL[e.type] || e.type}</span>
              <span className="txt">
                <b style={{ color: "var(--ink)" }}>{e.actor}</b> — {e.summary}
              </span>
              {e.amount_nzd ? <span className="amt">{money(e.amount_nzd)}</span> : null}
            </div>
          ))
        )}
      </div>
    </>
  );
}
