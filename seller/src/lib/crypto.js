/**
 * Client-side integrity and quality checks.
 *
 * Everything in this file runs in the browser. The dataset file is never
 * uploaded to compute any of it — that claim is the point of the Checks screen,
 * so keep it true: no fetch calls belong in here.
 */

/** SHA-256 of a File, as lowercase hex. Uses the Web Crypto API. */
export async function sha256File(file) {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Minimal quoted-field CSV splitter — this corpus has commas inside
 * radiologist_impression, so a plain split(",") would corrupt every such row.
 */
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

export function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { header: [], rows: [] };
  const header = splitCsvLine(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    return header.reduce((row, key, i) => {
      row[key] = cells[i] ?? "";
      return row;
    }, {});
  });
  return { header, rows };
}

/**
 * Columns that are legitimately empty for most records: a study with
 * primary_finding = no_finding has no secondary finding and no severity.
 * Counting them as "missing" would understate completeness and misrepresent
 * the corpus, so they are reported separately rather than folded into the
 * completeness figure.
 */
export const CONDITIONAL_COLUMNS = ["secondary_finding", "finding_severity"];

function distribution(rows, key) {
  const counts = new Map();
  for (const row of rows) {
    const value = (row[key] || "").trim() || "(blank)";
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

export function profileStructure(header, rows) {
  return { rowCount: rows.length, colCount: header.length };
}

export function profileCompleteness(header, rows) {
  const required = header.filter((c) => !CONDITIONAL_COLUMNS.includes(c));
  let missingRequired = 0;
  let missingConditional = 0;
  for (const row of rows) {
    for (const col of header) {
      if ((row[col] || "").trim() !== "") continue;
      if (CONDITIONAL_COLUMNS.includes(col)) missingConditional += 1;
      else missingRequired += 1;
    }
  }
  const denominator = rows.length * required.length;
  const completenessPct = denominator === 0 ? 100 : 100 - (missingRequired / denominator) * 100;
  return {
    missingRequired,
    missingConditional,
    completenessPct: Number(completenessPct.toFixed(2)),
  };
}

export function profileDuplicates(header, rows) {
  const seen = new Map();
  for (const row of rows) {
    const key = header.map((c) => row[c]).join("");
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  let duplicateRows = 0;
  for (const count of seen.values()) if (count > 1) duplicateRows += count - 1;
  return { duplicateRows };
}

export function profileClassBalance(rows) {
  return { findings: distribution(rows, "primary_finding") };
}

export function profileSites(rows) {
  return { sites: distribution(rows, "site_id"), regions: distribution(rows, "region") };
}

export const pct = (n, total) => (total === 0 ? "0.0" : ((n / total) * 100).toFixed(1));

/**
 * Identifiers are derived, never typed. Deriving them from the file's own
 * fingerprint means the same dataset always registers under the same ID, and
 * removes a required text field the owner could leave blank — which is exactly
 * what the gateway rejects with "dataset_id … required".
 */
export function deriveIds({ name, hash }) {
  const slug = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "dataset";
  return {
    dataset_id: `${slug}-${hash.slice(0, 6)}`.toUpperCase(),
    passport_id: `DPP-NZ-${new Date().getFullYear()}-${hash.slice(0, 6).toUpperCase()}`,
  };
}

/** Builds the two prose notes the passport carries into the 402 response. */
export function buildQualityNotes({ findings, sites, regions, rowCount }) {
  const siteRegion = new Map();
  // site_id maps 1:1 to region in this corpus; prefer the human-readable name.
  for (const [region] of regions) siteRegion.set(region, region);

  const topFindings = findings
    .filter(([name]) => name !== "(blank)")
    .slice(0, 1)
    .map(([name, n]) => `${name} ${pct(n, rowCount)}%`);

  const pneumo = findings.find(([name]) => name === "pneumothorax");
  if (pneumo) topFindings.push(`pneumothorax ${pct(pneumo[1], rowCount)}%`);

  const topRegion = regions[0];
  return {
    class_balance_note: topFindings.join(", "),
    site_concentration_note: topRegion
      ? `${topRegion[0]} ${pct(topRegion[1], rowCount)}% of studies`
      : "",
  };
}
