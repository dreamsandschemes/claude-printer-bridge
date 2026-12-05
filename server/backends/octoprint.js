// OctoPrint. Works with practically any USB-connected G-code printer
// (Creality Ender/CR, Prusa MK2/MK3, Anycubic, Artillery, Elegoo, Sovol...).

import { Backend, round, multipart } from './base.js';

export class OctoPrintBackend extends Backend {
  get typeLabel() {
    return 'OctoPrint';
  }

  authHeaders() {
    return this.p.apiKey ? { 'X-Api-Key': this.p.apiKey } : {};
  }

  #post(path, body) {
    return this.request('POST', path, { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, okStatuses: [200, 201, 204] });
  }

  async status() {
    let printer = null;
    try {
      printer = await this.request('GET', '/api/printer');
    } catch (err) {
      if (err.status !== 409) throw err;
    }
    const job = await this.request('GET', '/api/job');
    if (!printer) {
      return { state: 'disconnected', message: 'OctoPrint is running but not connected to the printer (check the USB cable and the Connection panel in OctoPrint).' };
    }
    const t = printer.temperature || {};
    const flags = printer.state?.flags || {};
    const state = flags.error ? 'error' : flags.cancelling ? 'cancelling' : flags.pausing ? 'pausing' : flags.paused ? 'paused' : flags.printing ? 'printing' : flags.ready ? 'idle' : String(printer.state?.text || 'unknown').toLowerCase();
    return {
      state,
      message: printer.state?.text,
      hotend: t.tool0 ? { temp: round(t.tool0.actual), target: round(t.tool0.target) } : undefined,
      bed: t.bed ? { temp: round(t.bed.actual), target: round(t.bed.target) } : undefined,
      chamber: t.chamber ? { temp: round(t.chamber.actual), target: round(t.chamber.target) } : undefined,
      file: job.job?.file?.path || job.job?.file?.name || undefined,
      progress_pct: job.progress?.completion != null ? round(job.progress.completion) : undefined,
      elapsed_s: job.progress?.printTime ?? undefined,
      remaining_s_estimate: job.progress?.printTimeLeft ?? undefined,
    };
  }

  async listFiles() {
    const r = await this.request('GET', '/api/files/local?recursive=true');
    const out = [];
    const walk = (list) => {
      for (const f of list || []) {
        if (f.type === 'folder') walk(f.children);
        else if (f.type === 'machinecode') out.push({ name: f.path || f.name, size_bytes: f.size, modified: f.date ? new Date(f.date * 1000).toISOString() : undefined });
      }
    };
    walk(r.files);
    out.sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
    return out;
  }

  async upload(file, { start }) {
    const fields = start ? { select: 'true', print: 'true' } : {};
    const r = await this.request('POST', '/api/files/local', { body: multipart(fields, file), timeoutMs: 15 * 60_000, okStatuses: [200, 201] });
    return { uploaded: r.files?.local?.path || file.name, print_started: Boolean(start && r.done !== false) };
  }

  async startPrint(name) {
    const path = name.split('/').map(encodeURIComponent).join('/');
    await this.#post(`/api/files/local/${path}`, { command: 'select', print: true });
    return { started: name };
  }

  async pause() {
    await this.#post('/api/job', { command: 'pause', action: 'pause' });
  }

  async resume() {
    await this.#post('/api/job', { command: 'pause', action: 'resume' });
  }

  async cancel() {
    await this.#post('/api/job', { command: 'cancel' });
  }

  async emergencyStop() {
    await this.#post('/api/printer/command', { commands: ['M112'] });
    return 'M112 sent. Most firmwares need a power cycle or reset (and an OctoPrint reconnect) afterwards.';
  }

  async setTemperature(kind, value) {
    if (kind === 'hotend') await this.#post('/api/printer/tool', { command: 'target', targets: { tool0: value } });
    else if (kind === 'bed') await this.#post('/api/printer/bed', { command: 'target', target: value });
    else await this.#post('/api/printer/chamber', { command: 'target', target: value });
  }

  async sendGcode(lines) {
    await this.#post('/api/printer/command', { commands: lines });
    return 'Sent. (OctoPrint does not return firmware replies through its API; check get_status or the OctoPrint terminal for results.)';
  }

  async snapshot() {
    if (this.p.cameraUrl) return this.fetchImage(this.p.cameraUrl);
    const base = await this.guard.baseUrl(this.p.port);
    const candidates = [`${base}/webcam/?action=snapshot`];
    try {
      const s = await this.request('GET', '/api/settings');
      const url = s.plugins?.classicwebcam?.snapshot || s.webcam?.snapshotUrl;
      if (url) {
        // OctoPi often stores the URL as seen from the Pi itself (127.0.0.1).
        const fixed = /^https?:\/\//i.test(url) ? url.replace(/\/\/(127\.0\.0\.1|localhost)(?=[:/])/i, `//${await this.guard.ip()}`) : base + url;
        candidates.push(fixed);
      }
    } catch {
      /* settings need admin rights on some setups */
    }
    let lastErr;
    for (const url of candidates) {
      try {
        return await this.fetchImage(url);
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`No camera image found (${lastErr?.message}).`);
  }
}
