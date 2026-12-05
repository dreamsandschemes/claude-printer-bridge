// Configuration loading.
//
// Sources (later ones add to earlier ones):
//   1. Environment variables, filled in by Claude Desktop from the extension
//      settings (secrets come from the OS keychain) or by Claude Code's .mcp.json.
//   2. An optional JSON file for several printers (PB_CONFIG_FILE).
//   3. Positional command-line arguments: folders that uploads may be read from.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PRINTER_TYPES = {
  moonraker: { port: 7125, label: 'Klipper via Moonraker (Mainsail/Fluidd; rooted Creality K1/K1C/K1 Max, Voron, Sovol, Elegoo Neptune 4, Qidi, Sonic Pad...)' },
  octoprint: { port: 80, label: 'OctoPrint (any USB printer: Ender 3, Prusa MK3, Anycubic, Artillery...)' },
  prusalink: { port: 80, label: 'PrusaLink (Prusa MK4/MK4S, MK3.9, XL, MINI, Core One)' },
  duet: { port: 80, label: 'RepRapFirmware / Duet (standalone or SBC)' },
  bambu: { port: 8883, label: 'Bambu Lab LAN mode (X1, P1, A1, H2D) - status & job control' },
  creality: { port: 9999, label: 'Creality stock firmware (K1, K1C, K1 Max, K1 SE, K2) - status & job control' },
};

// One printers file that every copy of the plugin reads by default (Claude
// Desktop extension, Claude Code plugin, any other MCP client), so printers
// are set up once. PB_STATE_DIR is used by tests to isolate it.
export function defaultConfigFile() {
  const dir = process.env.PB_STATE_DIR || path.join(os.homedir(), '.claude-printer-bridge');
  return path.join(dir, 'printers.json');
}

function env(name) {
  const v = process.env[name];
  if (v === undefined) return undefined;
  const t = String(v).trim();
  // An optional extension setting the user left empty arrives as an
  // unexpanded "${user_config.x}" placeholder or an empty string.
  if (!t || /^\$\{[^}]*\}$/.test(t)) return undefined;
  return t;
}

function bool(v, dflt) {
  if (v === undefined) return dflt;
  return /^(1|true|yes|on)$/i.test(String(v));
}

function num(v, dflt) {
  const n = Number(v);
  return v === undefined || !Number.isFinite(n) ? dflt : n;
}

function expandHome(p) {
  if (!p) return p;
  return p.replace(/^~(?=$|[\\/])/, os.homedir()).replace(/^\$\{HOME\}/, os.homedir());
}

// People naturally type their model or software name; map those to a type.
const TYPE_ALIASES = [
  [/^(creality|k1|k1c|k1 ?max|k1 ?se|k2( ?(plus|pro|base))?|creality ?(os|stock))$/, 'creality'],
  [/^(moonraker|klipper|mainsail|fluidd|voron|sonic ?pad|rooted ?k1c?)$/, 'moonraker'],
  [/^(octoprint|octopi|octo)$/, 'octoprint'],
  [/^(prusalink|prusa ?link|prusa|mk4s?|mk3\.?9|xl|mini\+?|core ?one)$/, 'prusalink'],
  [/^(duet|rrf|reprap(firmware)?|duet ?[23])$/, 'duet'],
  [/^(bambu|bambu ?lab|bambulab|x1c?|x1e|p1[ps]|a1( ?mini)?|h2d)$/, 'bambu'],
];

export function normalizeType(raw) {
  const t = String(raw || '').trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
  if (PRINTER_TYPES[t]) return t;
  for (const [re, type] of TYPE_ALIASES) if (re.test(t)) return type;
  return t;
}

function normalizePrinter(p, source) {
  const type = normalizeType(p.type);
  if (!PRINTER_TYPES[type]) {
    throw new Error(`${source}: printer "${p.name || '?'}" has unknown type "${p.type}". Use one of: ${Object.keys(PRINTER_TYPES).join(', ')}.`);
  }
  if (!p.host) throw new Error(`${source}: printer "${p.name || type}" needs a host (IP address or hostname).`);
  let apiKey = p.api_key;
  if (!apiKey && p.api_key_env) apiKey = env(p.api_key_env);
  const name = String(p.name || type).trim();
  if (!/^[\w .\-]{1,40}$/.test(name)) throw new Error(`${source}: printer name "${name}" must be 1-40 letters, digits, spaces, dots, dashes or underscores.`);
  return {
    name,
    type,
    host: String(p.host).trim(),
    port: p.port ? Number(p.port) : PRINTER_TYPES[type].port,
    source: p.source,
    apiKey: apiKey || undefined,
    username: p.username || undefined,
    serial: p.serial ? String(p.serial).trim() : undefined,
    cameraUrl: p.camera_url || undefined,
    https: Boolean(p.https),
  };
}

export function loadConfig(argv = process.argv.slice(2)) {
  const warnings = [];
  const printers = [];

  const single = {
    name: env('PB_PRINTER_NAME') || 'my-printer',
    type: env('PB_PRINTER_TYPE'),
    host: env('PB_PRINTER_HOST'),
    port: env('PB_PRINTER_PORT'),
    api_key: env('PB_PRINTER_API_KEY'),
    username: env('PB_PRINTER_USERNAME'),
    serial: env('PB_PRINTER_SERIAL'),
    camera_url: env('PB_CAMERA_URL'),
  };
  if (single.host || single.type) {
    try {
      printers.push(normalizePrinter({ ...single, source: 'app settings' }, 'Extension settings'));
    } catch (err) {
      warnings.push(err.message);
    }
  }

  let fileLimits = {};
  let fileData = {};
  let defaultName = env('PB_DEFAULT_PRINTER');
  const explicitFile = expandHome(env('PB_CONFIG_FILE'));
  const file = explicitFile || (fs.existsSync(defaultConfigFile()) ? defaultConfigFile() : undefined);
  if (file) {
    try {
      const stat = fs.statSync(file);
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      fileData = data;
      const list = Array.isArray(data.printers) ? data.printers : [];
      for (const p of list) {
        try {
          const np = normalizePrinter({ ...p, source: file }, path.basename(file));
          // The same printer set up both in the app and in the file is normal
          // (e.g. Claude Desktop settings + shared file): keep one, quietly.
          const same = printers.find((x) => x.name.toLowerCase() === np.name.toLowerCase());
          if (same && same.type === np.type && same.host === np.host) continue;
          printers.push(np);
        } catch (err) {
          warnings.push(err.message);
        }
      }
      if (process.platform !== 'win32' && (stat.mode & 0o077) && list.some((p) => p.api_key)) {
        warnings.push(`${file} contains API keys and is readable by other users on this computer. Run: chmod 600 "${file}" (or use "api_key_env" instead of "api_key").`);
      }
      fileLimits = data.limits || {};
      defaultName = defaultName || data.default_printer;
    } catch (err) {
      warnings.push(`Could not read printer config file ${file}: ${err.message}`);
    }
  }

  const names = new Set();
  for (const p of printers) {
    if (names.has(p.name.toLowerCase())) warnings.push(`Two printers are named "${p.name}"; only the first is used.`);
    names.add(p.name.toLowerCase());
  }

  const fileDirs = Array.isArray(fileData.upload_dirs) ? fileData.upload_dirs : [];
  const uploadDirs = [...argv, ...(env('PB_UPLOAD_DIRS') || '').split(path.delimiter), ...fileDirs]
    .map((d) => expandHome(String(d || '').trim()))
    .filter((d) => d && !/^\$\{/.test(d))
    .map((d) => {
      try {
        return fs.realpathSync(d);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  return {
    printers,
    defaultName,
    warnings,
    uploadDirs: [...new Set(uploadDirs)],
    // Safety caps from the app settings and the printers file combine by
    // taking the stricter (lower) value, so neither can loosen the other.
    limits: {
      maxHotend: strictest(env('PB_MAX_HOTEND_TEMP'), fileLimits.max_hotend_temp, 300),
      maxBed: strictest(env('PB_MAX_BED_TEMP'), fileLimits.max_bed_temp, 120),
      maxChamber: strictest(env('PB_MAX_CHAMBER_TEMP'), fileLimits.max_chamber_temp, 65),
      maxUploadMb: strictest(env('PB_MAX_UPLOAD_MB'), fileLimits.max_upload_mb, 512),
    },
    configFile: file || null,
    defaultConfigFile: defaultConfigFile(),
    readOnly: bool(env('PB_READ_ONLY'), false) || fileData.read_only === true,
    allowRemote: bool(env('PB_ALLOW_REMOTE_HOSTS'), false) || fileData.allow_remote_hosts === true,
    expertGcode: bool(env('PB_EXPERT_GCODE'), false) || fileData.expert_gcode === true,
    auditLog: bool(env('PB_AUDIT_LOG'), true),
  };
}

function strictest(envValue, fileValue, dflt) {
  const values = [envValue, fileValue].map((v) => (v === undefined || v === null || v === '' ? NaN : Number(v))).filter((v) => Number.isFinite(v));
  return values.length ? Math.min(...values) : dflt;
}
