// Local state: audit log of every action sent to a printer, and pinned TLS
// certificate fingerprints (trust-on-first-use) for printers with self-signed
// certificates. Stored privately under ~/.claude-printer-bridge/.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = process.env.PB_STATE_DIR || path.join(os.homedir(), '.claude-printer-bridge');
const AUDIT = path.join(DIR, 'audit.log');
const PINS = path.join(DIR, 'known_printers.json');
const MAX_AUDIT_BYTES = 5 * 1024 * 1024;

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
}

let auditEnabled = true;
export function setAuditEnabled(v) {
  auditEnabled = v;
}

/** Append one JSON line. Never includes credentials. */
export function audit(entry) {
  if (!auditEnabled) return;
  try {
    ensureDir();
    try {
      if (fs.statSync(AUDIT).size > MAX_AUDIT_BYTES) fs.renameSync(AUDIT, `${AUDIT}.1`);
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(AUDIT, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch {
    /* auditing must never break printer control */
  }
}

export function auditPath() {
  return AUDIT;
}

function readPins() {
  try {
    return JSON.parse(fs.readFileSync(PINS, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Trust-on-first-use certificate pinning. Returns null if OK, or an error
 * message if the fingerprint changed since the first connection.
 */
export function checkPin(id, fingerprint) {
  const pins = readPins();
  if (!pins[id]) {
    pins[id] = { fingerprint, first_seen: new Date().toISOString() };
    try {
      ensureDir();
      fs.writeFileSync(PINS, JSON.stringify(pins, null, 2), { mode: 0o600 });
    } catch {
      /* best effort */
    }
    return null;
  }
  if (pins[id].fingerprint !== fingerprint) {
    return (
      `The printer's security certificate changed since the first connection (${pins[id].first_seen}). ` +
      `This can mean a different device is answering at that address. If you replaced the printer or reset its firmware, ` +
      `delete the "${id}" entry from ${PINS} and try again.`
    );
  }
  return null;
}
