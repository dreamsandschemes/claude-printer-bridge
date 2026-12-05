// Creality stock firmware (K1, K1C, K1 Max, K1 SE, K2 family; also Hi/Ender 3
// V3 on some firmware) via the WebSocket on port 9999 that Creality Print uses.
//
// SECURITY: this socket has had remote-code-execution bugs in the past. This
// backend therefore only ever sends a fixed allowlist of message shapes built
// here from validated numbers/booleans - never user- or model-supplied keys -
// and raw G-code passes through the same safety classifier as every backend.
// Rooted printers should use the "moonraker" type instead (more features).

import { Backend, round } from './base.js';
import { connectWebSocket } from '../ws.js';

// Only meanings confirmed from Creality's published table and seen on real hardware.
const CREALITY_ERROR_KEYS = {
  104: 'Foreign object detected on the print bed by the AI camera; printing paused. Check the bed is empty (leftover parts, purge strands, tools). A false alarm can come from a dark chamber or reflections; turning the light on helps.',
};

const SAFE_PATH = /^\/usr\/data\/printer_data\/gcodes\/[\w .()\-+]{1,200}\.(gcode|gco|g)$/i;

export class CrealityBackend extends Backend {
  get typeLabel() {
    return 'Creality (stock firmware)';
  }

  async #session(fn, { timeoutMs = 8000 } = {}) {
    const ip = await this.guard.ip();
    const ws = await connectWebSocket({ host: ip, port: this.p.port, subprotocol: 'wsslicer', timeoutMs });
    const state = {};
    const listeners = new Set();
    ws.on('message', (text) => {
      if (text === 'ok') return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg && msg.ModeCode === 'heart_beat') {
        ws.send('ok');
        return;
      }
      if (msg && typeof msg === 'object') {
        Object.assign(state, msg);
        for (const l of listeners) l(msg);
      }
    });
    ws.on('error', () => {});
    try {
      return await fn({
        send: (obj) => ws.send(JSON.stringify(obj)),
        state,
        waitFor: (pred, ms) =>
          new Promise((resolve) => {
            if (pred(state)) return resolve(true);
            const t = setTimeout(() => {
              listeners.delete(l);
              resolve(false);
            }, ms);
            const l = () => {
              if (pred(state)) {
                clearTimeout(t);
                listeners.delete(l);
                resolve(true);
              }
            };
            listeners.add(l);
          }),
      });
    } finally {
      ws.close();
    }
  }

  async #set(params, settleMs = 600) {
    await this.#session(async (s) => {
      s.send({ method: 'set', params });
      await new Promise((r) => setTimeout(r, settleMs));
    });
  }

  async #snapshotState() {
    return this.#session(async (s) => {
      s.send({ method: 'get', params: { ReqPrinterPara: 1 } });
      s.send({ method: 'get', params: { reqPrintObjects: 1 } });
      const ok = await s.waitFor((st) => st.nozzleTemp !== undefined && st.bedTemp0 !== undefined, 4000);
      if (!ok && !Object.keys(s.state).length) throw new Error('The printer connected but sent no status.');
      // Temperatures and job state arrive in separate frames; don't report
      // "idle" just because the job frame hasn't landed yet.
      await s.waitFor((st) => st.state !== undefined || st.printProgress !== undefined || st.printFileName !== undefined, 1500);
      return s.state;
    });
  }

  async status() {
    const st = await this.#snapshotState();
    const n = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const progress = n(st.printProgress ?? st.dProgress);
    let state = 'idle';
    const s = n(st.state);
    if (st.printFileName) {
      if (s === 5) state = 'paused';
      else if (s === 4) state = 'stopped';
      else if (s === 1) state = 'printing';
      else if ([0, 7, 9].includes(s)) state = progress >= 100 ? 'completed' : 'processing';
      else if (progress >= 100 || s === 2) state = 'completed';
    }
    if (state === 'idle' && n(st.withSelfTest) > 1 && n(st.withSelfTest) < 100) state = 'self-testing';
    if (n(st.deviceState) === 7) state = 'homing';
    // The K1 keeps reporting its last error after a job ends, so an error code
    // alone doesn't mean the printer is in an error state right now.
    const hasErr = st.err && Number(st.err.errcode) !== 0;
    let error;
    if (hasErr) {
      const key = n(st.err.key);
      error = {
        code: st.err.errcode,
        key: st.err.key,
        meaning: CREALITY_ERROR_KEYS[key] || 'Look up this key in the Creality K1 error code summary: https://wiki.creality.com/en/k1-flagship-series/k1-series-general-documents/error-code-summary',
        // Printing/processing means the printer moved past the error; only a
        // printer-initiated pause or an idle error state is still current.
        active: state === 'paused' || state === 'error' || state === 'idle',
      };
      if (state === 'paused') error.note = 'The printer paused itself because of this error. Have the user check the printer before resuming.';
      if (state === 'idle' && !st.printFileName) state = 'error';
    }
    return {
      state,
      hotend: { temp: round(n(st.nozzleTemp)), target: round(n(st.targetNozzleTemp)) },
      bed: { temp: round(n(st.bedTemp0)), target: round(n(st.targetBedTemp0)) },
      chamber: st.boxTemp !== undefined ? { temp: round(n(st.boxTemp)), target: st.targetBoxTemp !== undefined ? round(n(st.targetBoxTemp)) : undefined } : undefined,
      printer_max_temps: st.maxNozzleTemp !== undefined ? { hotend: n(st.maxNozzleTemp), bed: n(st.maxBedTemp) } : undefined,
      file: st.printFileName ? String(st.printFileName).split('/').pop() : undefined,
      progress_pct: progress,
      elapsed_s: n(st.printJobTime),
      remaining_s_estimate: n(st.printLeftTime ?? st.printTimeLeft),
      layer: st.layer !== undefined ? { current: n(st.layer), total: n(st.TotalLayer) } : undefined,
      error,
      fans_pct: { model: n(st.modelFanPct), case: n(st.caseFanPct), side: n(st.auxiliaryFanPct) },
      light_on: st.lightSw !== undefined ? Number(st.lightSw) === 1 : undefined,
      model: st.model || undefined,
      firmware: st.modelVersion || undefined,
      speed_pct: n(st.curFeedratePct),
    };
  }

  async #fileList() {
    return this.#session(async (s) => {
      s.send({ method: 'get', params: { reqGcodeFile: 1 } });
      await s.waitFor((st) => st.retGcodeFileInfo2 !== undefined || st.retGcodeFileInfo !== undefined, 5000);
      const raw = s.state.retGcodeFileInfo2 ?? s.state.retGcodeFileInfo ?? [];
      // K1C firmware 1.3.x sends {totalNum, fileInfo: "dir:name:size:layerH:ctime:n:thumb;..."}.
      if (typeof raw?.fileInfo === 'string') return parseFileInfoString(raw.fileInfo);
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fileInfo) ? raw.fileInfo : [];
      return list
        .map((f) => {
          if (typeof f === 'string') return { path: f };
          const path = f.path && f.name ? `${String(f.path).replace(/\/$/, '')}/${f.name}` : f.path || f.name || f.file_name;
          return { path, size_bytes: f.size ?? f.file_size, modified: f.create_time ?? f.modified };
        })
        .filter((f) => typeof f.path === 'string');
    });
  }

  async listFiles() {
    const files = await this.#fileList();
    const out = files.map((f) => ({ name: f.path.split('/').pop(), size_bytes: f.size_bytes, modified: toIso(f.modified) }));
    out.sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
    return out;
  }

  async startPrint(name) {
    // Only files that already exist on the printer, matched exactly, inside the
    // standard G-code folder, with a conservative character set.
    const files = await this.#fileList();
    const match = files.find((f) => f.path === name || f.path.split('/').pop() === name);
    if (!match) throw new Error(`"${name}" is not in the printer's file list. Use list_files to see what is on the printer.`);
    const full = match.path.startsWith('/') ? match.path : `/usr/data/printer_data/gcodes/${match.path}`;
    if (!SAFE_PATH.test(full)) throw new Error('That file name contains characters this extension will not send to a Creality printer. Rename it (letters, digits, spaces, - _ . ( ) only) and re-upload.');
    await this.#set({ opGcodeFile: `printprt:${full}` }, 1500);
    return { started: full.split('/').pop(), note: 'Verified on K1C firmware 1.3.3.46. The printer runs its own checks before printing (AI foreign-object detection, filament sensor); call get_status after ~30 s to confirm it is really printing.' };
  }

  async pause() {
    await this.#set({ pause: 1 });
  }

  async resume() {
    await this.#set({ pause: 0 });
  }

  async cancel() {
    await this.#set({ stop: 1 });
  }

  async emergencyStop() {
    await this.#session(async (s) => {
      s.send({ method: 'set', params: { gcodeCmd: 'M112' } });
      s.send({ method: 'set', params: { stop: 1 } });
      await new Promise((r) => setTimeout(r, 600));
    });
    return 'Emergency stop sent (Klipper M112). The printer must be restarted (power cycle) before it will print again.';
  }

  async setTemperature(kind, value) {
    const v = Math.round(value);
    if (kind === 'hotend') await this.#set({ nozzleTempControl: v });
    else if (kind === 'bed') await this.#set({ bedTempControl: { num: 0, val: v } });
    else await this.#set({ boxTempControl: v });
  }

  async sendGcode(lines) {
    // Defence in depth: the stock socket has had command-injection bugs, so
    // only plain G-code characters are forwarded (no quotes, $, ;, |, &, ` ...).
    const bad = lines.find((l) => !/^[A-Za-z0-9 _.=:\-+*\/,#]+$/.test(l));
    if (bad) throw new Error(`For safety, G-code sent to a stock Creality printer may only contain letters, digits, spaces and . = : - + * / , # characters. Refused: ${bad}`);
    await this.#session(async (s) => {
      for (const line of lines) {
        s.send({ method: 'set', params: { gcodeCmd: line } });
        await new Promise((r) => setTimeout(r, 250));
      }
      await new Promise((r) => setTimeout(r, 500));
    });
    return 'Sent. The stock Creality socket does not return G-code replies; use get_status to see the effect.';
  }

  async setLight(on) {
    await this.#set({ lightSw: on ? 1 : 0 });
  }

  async upload() {
    this.unsupported('Uploading files', 'With stock firmware, send files from Creality Print or OrcaSlicer (Device tab > Send). If the printer is rooted, switch this extension to the "moonraker" type for uploads.');
  }

  async snapshot() {
    if (this.p.cameraUrl) return this.fetchImage(this.p.cameraUrl);
    const base = await this.guard.baseUrl(8080);
    try {
      return await this.fetchImage(`${base}/?action=snapshot`);
    } catch {
      try {
        return await this.fetchImage(`${base}/?action=stream`);
      } catch {
        throw new Error('No camera image on port 8080. Newer K1C/K1 Max firmware (1.3.5.22+) streams the camera over WebRTC only, which this extension cannot read. Rooted printers can expose an MJPEG snapshot URL.');
      }
    }
  }
}

/** Parse "dir:name:size:layerHeight:ctime:n:thumbnail;..." (names may contain ':'). */
export function parseFileInfoString(text) {
  const out = [];
  for (const rec of String(text).split(';')) {
    if (!rec.trim()) continue;
    const first = rec.indexOf(':');
    if (first < 0) continue;
    const dir = rec.slice(0, first);
    const parts = rec.slice(first + 1).split(':');
    if (parts.length < 6) continue;
    parts.pop(); // thumbnail path
    parts.pop(); // unknown counter
    const ctime = Number(parts.pop());
    parts.pop(); // layer height
    const size = Number(parts.pop());
    const name = parts.join(':');
    if (!name) continue;
    out.push({ path: `${dir.replace(/\/$/, '')}/${name}`, size_bytes: Number.isFinite(size) ? size : undefined, modified: Number.isFinite(ctime) ? ctime : undefined });
  }
  return out;
}

function toIso(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (Number.isFinite(n) && n > 1e9) return new Date(n * 1000).toISOString();
  return String(v);
}
