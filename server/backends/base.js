import { HostGuard, guardedFetch, json } from '../net.js';

export class Unsupported extends Error {}

/** Common plumbing for HTTP-based printer backends. */
export class Backend {
  constructor(printer, config) {
    this.p = printer;
    this.config = config;
    this.guard = new HostGuard(printer.host, { allowRemote: config.allowRemote });
  }

  get typeLabel() {
    return this.p.type;
  }

  unsupported(what, hint = '') {
    throw new Unsupported(`${what} is not available for ${this.typeLabel} printers through their network API.${hint ? ' ' + hint : ''}`);
  }

  authHeaders() {
    return {};
  }

  async request(method, path, { body, headers = {}, timeoutMs, maxBytes, port = this.p.port, scheme = this.p.https ? 'https' : 'http', expectJson = true, okStatuses } = {}) {
    const base = await this.guard.baseUrl(port, scheme);
    const res = await guardedFetch(base + path, { method, body, headers: { ...this.authHeaders(), ...headers }, timeoutMs, maxBytes });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`The printer rejected the credentials (HTTP ${res.status}). Check the API key / password in the extension settings.`);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`The printer answered with a redirect (HTTP ${res.status}); redirects are not followed for safety. Check the port and whether it needs https.`);
    }
    if (okStatuses ? !okStatuses.includes(res.status) : res.status >= 400) {
      const detail = json(res.body);
      const msg = (detail && (detail.error?.message || detail.error || detail.message || detail.title)) || res.body.toString('utf8').slice(0, 300);
      const err = new Error(`Printer returned HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
      err.status = res.status;
      throw err;
    }
    if (!expectJson) return res;
    return json(res.body) ?? {};
  }

  /** Fetch one JPEG from a snapshot or MJPEG URL, which must point at this printer's host. */
  async fetchImage(url) {
    const u = new URL(url);
    const printerIp = await this.guard.ip();
    const targetGuard = new HostGuard(u.hostname, { allowRemote: this.config.allowRemote });
    const targetIp = await targetGuard.ip();
    if (targetIp !== printerIp) {
      throw new Error(`Camera URL host ${u.hostname} is not the printer's host; refusing to fetch it.`);
    }
    u.hostname = targetIp.includes(':') ? `[${targetIp}]` : targetIp;
    const res = await guardedFetch(u.toString(), { timeoutMs: 10_000, maxBytes: 12 * 1024 * 1024, firstJpeg: true, headers: this.authHeaders() });
    if (res.status >= 400) throw new Error(`Camera returned HTTP ${res.status}.`);
    const type = String(res.headers.get('content-type') || '');
    if (res.isJpeg || /image\/jpe?g/.test(type)) return { data: res.body, mimeType: 'image/jpeg' };
    if (/image\/png/.test(type)) return { data: res.body, mimeType: 'image/png' };
    throw new Error('The camera URL did not return an image.');
  }

  // Default implementations: every backend overrides what it supports.
  async status() { this.unsupported('Status'); }
  async listFiles() { this.unsupported('Listing files'); }
  async upload() { this.unsupported('Uploading files'); }
  async startPrint() { this.unsupported('Starting a print'); }
  async pause() { this.unsupported('Pausing'); }
  async resume() { this.unsupported('Resuming'); }
  async cancel() { this.unsupported('Cancelling'); }
  async emergencyStop() { this.unsupported('Emergency stop'); }
  async setTemperature() { this.unsupported('Setting temperatures'); }
  async sendGcode() { this.unsupported('Sending G-code'); }
  async setLight() { this.unsupported('Light control'); }
  async snapshot() {
    if (this.p.cameraUrl) return this.fetchImage(this.p.cameraUrl);
    this.unsupported('Camera snapshots', 'Set a camera snapshot URL in the extension settings if your printer has a webcam.');
  }
}

export function round(n, d = 1) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null;
}

export function multipart(fields, file) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append('file', file.blob, file.name);
  return form;
}
