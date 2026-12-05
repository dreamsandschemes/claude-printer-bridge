// Local file access for uploads. The server can only read print files
// (G-code) from folders the user chose in the settings, and scans text G-code
// for dangerous commands before it is sent to a printer.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { classifyGcode } from './safety.js';

const EXTENSIONS = new Set(['.gcode', '.gco', '.g', '.bgcode']);
const INTERESTING = /^(?:N\d+\s+)?(?:M(?:104|109|140|190|141|191|568|303|500|502|42|43|950|302|906|907|997|28|29|928|929|551|552|553|554|586|587|588|589|260|261|211)\b|G10\b|[A-Z_]{3,}\b)/i;

export function resolveUploadPath(localPath, uploadDirs, maxMb) {
  if (!uploadDirs.length) {
    throw new Error('No upload folders are configured, so this extension cannot read files. Add a folder (for example your Downloads folder) under "Folders Claude may upload from" in the extension settings.');
  }
  if (typeof localPath !== 'string' || !localPath.trim()) throw new Error('local_path is required.');
  const expanded = localPath.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  let real;
  try {
    real = fs.realpathSync(path.resolve(expanded));
  } catch {
    throw new Error(`File not found: ${localPath}`);
  }
  const inside = uploadDirs.some((dir) => {
    const rel = path.relative(dir, real);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (!inside) {
    throw new Error(`For safety, files can only be uploaded from these folders: ${uploadDirs.join(', ')}. Move the file there (or add its folder in the extension settings).`);
  }
  const ext = path.extname(real).toLowerCase();
  if (!EXTENSIONS.has(ext)) {
    throw new Error(`Only sliced print files can be uploaded (${[...EXTENSIONS].join(', ')}). "${path.basename(real)}" looks like ${ext || 'an unknown type'}; slice STL/3MF models in your slicer first.`);
  }
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw new Error('That path is not a regular file.');
  if (stat.size > maxMb * 1024 * 1024) throw new Error(`File is ${Math.round(stat.size / 1024 / 1024)} MB; the limit is ${maxMb} MB.`);
  if (stat.size === 0) throw new Error('File is empty.');
  return { real, size: stat.size, ext };
}

/** Make a printer-safe file name: no paths, quotes, or control characters. */
export function safeRemoteName(name) {
  const base = path.basename(String(name)).normalize('NFKC');
  let cleaned = base.replace(/[^\w .()\-+]/g, '_').replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(/^\.+/, '');
  if (!cleaned || cleaned.length > 200) throw new Error('Invalid file name.');
  return cleaned;
}

/** Validate a file name/path that is already on the printer. */
export function safePrinterFilename(name) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('filename is required.');
  const n = name.trim().replace(/^\/+/, '');
  if (n.length > 255) throw new Error('File name too long.');
  if (/["'`$\\;|&<>\r\n\0]/.test(n)) throw new Error('File name contains characters that are not allowed.');
  if (n.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) throw new Error('File name may not contain "." or ".." path segments.');
  return n;
}

/**
 * Scan a text G-code file for commands the safety policy forbids (firmware,
 * network, shell, over-limit temperatures). Binary .bgcode cannot be scanned.
 */
export async function scanGcodeFile(file, limits) {
  if (file.ext === '.bgcode') return { scanned: false, issues: [], warnings: [] };
  const issues = [];
  const warnings = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file.real, { encoding: 'utf8' }), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    n++;
    const trimmed = line.trimStart();
    if (!trimmed || trimmed[0] === ';' || !INTERESTING.test(trimmed)) continue;
    if (/^(G[0-3]|G9[0-2]|M10[67]|M8[34]|M220|M221|M73|M117|M204|M205)\b/i.test(trimmed)) continue;
    // Sliced files legitimately contain some "expert" commands in start
    // G-code (e.g. SET_KINEMATIC_POSITION), so those become warnings shown in
    // the confirmation. Never-allowed commands and over-limit temperatures block.
    const r = classifyGcode(trimmed.slice(0, 250), limits, { expert: true });
    if (r.level === 'blocked') {
      issues.push(`line ${n}: ${r.blocked.join(' ')}`);
      if (issues.length >= 10) break;
    } else if (r.notes.length && warnings.length < 10) {
      warnings.push(`line ${n}: ${r.notes.join(' ')}`);
    }
  }
  return { scanned: true, lines: n, issues, warnings };
}

export async function fileBlob(real) {
  if (typeof fs.openAsBlob === 'function') return fs.openAsBlob(real);
  return new Blob([await fs.promises.readFile(real)]);
}
