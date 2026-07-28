/**
 * Licence certificate issuing and signing (§5.3).
 *
 * The signature is a real HMAC-SHA256 over the canonical JSON of the
 * certificate with `signature` omitted. The key is a demo constant unless
 * DATATOLL_SIGNING_SECRET is set — real crypto, demo key (see README).
 */

const crypto = require("crypto");

const SIGNING_SECRET = process.env.DATATOLL_SIGNING_SECRET || "datatoll-demo-signing-key-2026";

/**
 * Stable key ordering so the same certificate always hashes the same way —
 * JSON.stringify alone would depend on insertion order.
 */
function canonicalise(value) {
  if (Array.isArray(value)) return value.map(canonicalise);
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        acc[key] = canonicalise(value[key]);
        return acc;
      }, {});
  }
  return value;
}

function sign(payload) {
  const canonical = JSON.stringify(canonicalise(payload));
  return crypto.createHmac("sha256", SIGNING_SECRET).update(canonical).digest("hex");
}

function verify(certificate) {
  const { signature, ...payload } = certificate;
  return sign(payload) === signature;
}

function addMonths(date, months) {
  const d = new Date(date.getTime());
  const targetMonth = d.getMonth() + months;
  const day = d.getDate();
  d.setMonth(targetMonth);
  // Clamp to the last day of the target month (e.g. 31 Jan + 1 month).
  if (d.getDate() !== day) d.setDate(0);
  return d;
}

function issueCertificate({ licenceId, datasetId, passport, licensee, intendedUse }) {
  const issuedAt = new Date();
  const expiresAt = addMonths(issuedAt, passport.licence.term_months);

  const payload = {
    licence_id: licenceId,
    dataset_id: datasetId,
    passport_id: passport.passport_id,
    licensee,
    intended_use: intendedUse,
    type: "bulk",
    price_nzd: passport.licence.bulk_price_nzd,
    issued_at: issuedAt.toISOString(),
    expires_at: expiresAt.toISOString(),
    permitted_use: passport.permitted_use,
    prohibited_use: passport.prohibited_use,
    integrity_hash: passport.integrity_hash,
  };

  return { ...payload, signature: sign(payload) };
}

function isExpired(certificate, now = new Date()) {
  return new Date(certificate.expires_at).getTime() <= now.getTime();
}

module.exports = { issueCertificate, sign, verify, isExpired };
