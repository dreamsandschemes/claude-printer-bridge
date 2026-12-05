// PrusaLink (Prusa MK4/MK4S, MK3.9, XL, MINI/MINI+, Core One). PrusaLink uses
// HTTP Digest auth (user "maker", password shown on the printer under
// Settings > Network > PrusaLink); older builds accept an X-Api-Key header.
// PrusaLink deliberately exposes no raw G-code or temperature endpoint.

import crypto from 'node:crypto';
import { Backend, round } from './base.js';
import { guardedFetch, json } from '../net.js';

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

export class PrusaLinkBackend extends Backend {
  get typeLabel() {
    return 'PrusaLink';
  }

  async request(method, path, opts = {}) {
    const base = await this.guard.baseUrl(this.p.port, this.p.https ? 'https' : 'http');
    const headers = { ...(opts.headers || {}) };
    if (this.p.apiKey && this.digest === undefined) headers['X-Api-Key'] = this.p.apiKey;
    if (this.digest) headers.Authorization = this.#digestHeader(method, path);
    let res = await guardedFetch(base + path, { method, headers, body: opts.body, timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes });
    const challenge = res.headers.get('www-authenticate');
    if (res.status === 401 && challenge && /^digest/i.test(challenge) && this.p.apiKey) {
      this.digest = parseChallenge(challenge);
      delete headers['X-Api-Key'];
      headers.Authorization = this.#digestHeader(method, path);
      res = await guardedFetch(base + path, { method, headers, body: typeof opts.body === 'function' ? opts.body() : opts.body, timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes });
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('PrusaLink rejected the password/API key. Use the PrusaLink password from the printer (Settings > Network > PrusaLink); the username is usually "maker".');
    }
    if (res.status === 409) throw Object.assign(new Error('The printer refused because it is busy or in the wrong state for that action (HTTP 409).'), { status: 409 });
    if (res.status >= 400) throw Object.assign(new Error(`PrusaLink returned HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 200)}`), { status: res.status });
    return opts.expectJson === false ? res : json(res.body) ?? {};
  }

  #digestHeader(method, uri) {
    const d = this.digest;
    const user = this.p.username || 'maker';
    const ha1 = md5(`${user}:${d.realm}:${this.p.apiKey}`);
    const ha2 = md5(`${method}:${uri}`);
    if (d.qop && /\bauth\b/.test(d.qop)) {
      this.nc = (this.nc || 0) + 1;
      const nc = this.nc.toString(16).padStart(8, '0');
      const cnonce = crypto.randomBytes(8).toString('hex');
      const response = md5(`${ha1}:${d.nonce}:${nc}:${cnonce}:auth:${ha2}`);
      return `Digest username="${user}", realm="${d.realm}", nonce="${d.nonce}", uri="${uri}", qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"${d.opaque ? `, opaque="${d.opaque}"` : ''}`;
    }
    const response = md5(`${ha1}:${d.nonce}:${ha2}`);
    return `Digest username="${user}", realm="${d.realm}", nonce="${d.nonce}", uri="${uri}", response="${response}"${d.opaque ? `, opaque="${d.opaque}"` : ''}`;
  }

  async #storage() {
    const r = await this.request('GET', '/api/v1/storage');
    const list = r.storage_list || [];
    const s = list.find((x) => x.available !== false && !x.read_only) || list[0];
    if (!s) throw new Error('No storage (USB stick) found on the printer.');
    return s.path.replace(/^\/+/, '');
  }

  async #jobId() {
    const s = await this.request('GET', '/api/v1/status');
    if (!s.job?.id) throw new Error('No print job is running.');
    return s.job.id;
  }

  async status() {
    const s = await this.request('GET', '/api/v1/status');
    const pr = s.printer || {};
    let file;
    if (s.job?.id) {
      try {
        const j = await this.request('GET', '/api/v1/job');
        file = j.file?.display_name || j.file?.name;
      } catch {
        /* job just ended */
      }
    }
    return {
      state: String(pr.state || 'unknown').toLowerCase(),
      hotend: { temp: round(pr.temp_nozzle), target: round(pr.target_nozzle) },
      bed: { temp: round(pr.temp_bed), target: round(pr.target_bed) },
      file,
      progress_pct: s.job?.progress != null ? round(s.job.progress) : undefined,
      elapsed_s: s.job?.time_printing ?? undefined,
      remaining_s_estimate: s.job?.time_remaining ?? undefined,
      position: pr.axis_x != null ? [round(pr.axis_x, 2), round(pr.axis_y, 2), round(pr.axis_z, 2)] : undefined,
      speed_pct: pr.speed,
      fan_print_rpm: pr.fan_print,
    };
  }

  async listFiles() {
    const storage = await this.#storage();
    const r = await this.request('GET', `/api/v1/files/${storage}`);
    return (r.children || [])
      .filter((c) => c.type === 'PRINT_FILE')
      .map((c) => ({ name: c.name, display_name: c.display_name, size_bytes: c.size, modified: c.m_timestamp ? new Date(c.m_timestamp * 1000).toISOString() : undefined }))
      .sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
  }

  async upload(file, { start }) {
    const storage = await this.#storage();
    if (this.digest === undefined && this.p.apiKey) await this.request('GET', '/api/version').catch(() => {}); // obtain digest nonce before sending the body
    const path = `/api/v1/files/${storage}/${encodeURIComponent(file.name)}`;
    await this.request('PUT', path, {
      body: file.blob,
      headers: { 'Content-Type': 'application/octet-stream', 'Print-After-Upload': start ? '?1' : '?0', Overwrite: '?0' },
      timeoutMs: 15 * 60_000,
    });
    return { uploaded: file.name, print_started: Boolean(start) };
  }

  async startPrint(name) {
    const storage = await this.#storage();
    await this.request('POST', `/api/v1/files/${storage}/${name.split('/').map(encodeURIComponent).join('/')}`);
    return { started: name };
  }

  async pause() {
    await this.request('PUT', `/api/v1/job/${await this.#jobId()}/pause`);
  }

  async resume() {
    await this.request('PUT', `/api/v1/job/${await this.#jobId()}/resume`);
  }

  async cancel() {
    await this.request('DELETE', `/api/v1/job/${await this.#jobId()}`);
  }

  async emergencyStop() {
    await this.cancel();
    return 'PrusaLink has no emergency-stop command, so the print job was stopped instead. If anything is still moving or heating, use the printer\'s reset button or power switch.';
  }

  async setTemperature() {
    this.unsupported('Setting temperatures', 'PrusaLink only exposes job control. Use the printer screen, or preheat via a G-code file.');
  }

  async sendGcode() {
    this.unsupported('Raw G-code', 'PrusaLink does not allow sending G-code over the network.');
  }
}

function parseChallenge(h) {
  const out = {};
  for (const m of h.replace(/^digest\s+/i, '').matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}
