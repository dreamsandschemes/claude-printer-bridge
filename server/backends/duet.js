// RepRapFirmware (Duet 2/3, and boards running RRF such as some LPC/STM32
// conversions). Supports both standalone mode (rr_* HTTP API) and SBC mode
// (DuetSoftwareFramework REST API).

import { Backend, round } from './base.js';

export class DuetBackend extends Backend {
  get typeLabel() {
    return 'RepRapFirmware/Duet';
  }

  authHeaders() {
    return this.sessionKey ? { 'X-Session-Key': String(this.sessionKey) } : {};
  }

  async #connect() {
    if (this.mode) return;
    const pw = encodeURIComponent(this.p.apiKey || '');
    try {
      const r = await this.request('GET', `/rr_connect?password=${pw}&time=${encodeURIComponent(new Date().toISOString().slice(0, 19))}`);
      if (r.err === 1) throw new Error('The Duet rejected the password (set with M551 on the printer).');
      if (r.err) throw new Error(`Duet refused the connection (err ${r.err}); too many sessions?`);
      this.sessionKey = r.sessionKey;
      this.mode = 'standalone';
    } catch (err) {
      if (err.status !== 404) throw err;
      if (this.p.apiKey) {
        const r = await this.request('GET', `/machine/connect?password=${pw}`);
        this.sessionKey = r.sessionKey;
      }
      this.mode = 'sbc';
    }
  }

  async #model() {
    await this.#connect();
    if (this.mode === 'standalone') {
      const parts = {};
      for (const key of ['state', 'heat', 'job', 'tools', 'move']) {
        const r = await this.request('GET', `/rr_model?key=${key}&flags=d99vno`);
        parts[key] = r.result;
      }
      return parts;
    }
    try {
      return await this.request('GET', '/machine/model');
    } catch {
      return this.request('GET', '/machine/status');
    }
  }

  async status() {
    const m = await this.#model();
    const heaters = m.heat?.heaters || [];
    const h = (i) => (i != null && i >= 0 && heaters[i] ? { temp: round(heaters[i].current), target: heaters[i].state === 'off' ? 0 : round(heaters[i].active) } : undefined);
    const toolHeater = m.tools?.[0]?.heaters?.[0];
    const job = m.job || {};
    const size = job.file?.size;
    const progress = size && job.filePosition != null ? (job.filePosition / size) * 100 : undefined;
    return {
      state: m.state?.status || 'unknown',
      message: m.state?.displayMessage || undefined,
      hotend: h(toolHeater),
      bed: h(m.heat?.bedHeaters?.[0]),
      chamber: h(m.heat?.chamberHeaters?.[0]),
      file: job.file?.fileName || undefined,
      progress_pct: progress != null ? round(progress) : undefined,
      elapsed_s: job.duration ?? undefined,
      remaining_s_estimate: job.timesLeft?.slicer ?? job.timesLeft?.file ?? undefined,
      layer: job.layer != null ? { current: job.layer, total: job.file?.numLayers } : undefined,
      position: m.move?.axes ? m.move.axes.slice(0, 3).map((a) => round(a.userPosition, 2)) : undefined,
    };
  }

  async #gcode(code) {
    await this.#connect();
    if (this.mode === 'standalone') {
      await this.request('GET', `/rr_gcode?gcode=${encodeURIComponent(code)}`, { timeoutMs: 30_000 });
      await new Promise((r) => setTimeout(r, 300));
      const reply = await this.request('GET', '/rr_reply', { expectJson: false });
      return reply.body.toString('utf8').trim();
    }
    const r = await this.request('POST', '/machine/code', { body: code, headers: { 'Content-Type': 'text/plain' }, expectJson: false, timeoutMs: 180_000 });
    return r.body.toString('utf8').trim();
  }

  async listFiles() {
    await this.#connect();
    if (this.mode === 'standalone') {
      const r = await this.request('GET', `/rr_filelist?dir=${encodeURIComponent('0:/gcodes')}`);
      return (r.files || []).filter((f) => f.type === 'f').map((f) => ({ name: f.name, size_bytes: f.size, modified: f.date }));
    }
    const r = await this.request('GET', `/machine/directory/${encodeURIComponent('0:/gcodes')}`);
    return (Array.isArray(r) ? r : []).filter((f) => f.type === 'f').map((f) => ({ name: f.name, size_bytes: f.size, modified: f.lastModified }));
  }

  async upload(file, { start }) {
    await this.#connect();
    const remote = `0:/gcodes/${file.name}`;
    if (this.mode === 'standalone') {
      const r = await this.request('POST', `/rr_upload?name=${encodeURIComponent(remote)}`, { body: file.blob, headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: 15 * 60_000 });
      if (r.err) throw new Error(`Upload failed (err ${r.err}).`);
    } else {
      await this.request('PUT', `/machine/file/${encodeURIComponent(remote)}`, { body: file.blob, headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: 15 * 60_000, expectJson: false });
    }
    if (start) await this.startPrint(file.name);
    return { uploaded: file.name, print_started: Boolean(start) };
  }

  async startPrint(name) {
    await this.#gcode(`M32 "0:/gcodes/${name}"`);
    return { started: name };
  }

  async pause() {
    await this.#gcode('M25');
  }

  async resume() {
    await this.#gcode('M24');
  }

  async cancel() {
    await this.#gcode('M25');
    await new Promise((r) => setTimeout(r, 1500));
    await this.#gcode('M0');
  }

  async emergencyStop() {
    await this.#gcode('M112');
    return 'M112 sent. Send M999 (via send_gcode) to reset the board once it is safe.';
  }

  async setTemperature(kind, value) {
    if (kind === 'hotend') await this.#gcode(value > 0 ? `M568 P0 S${value} A2` : 'M568 P0 S0 R0 A0');
    else if (kind === 'bed') await this.#gcode(`M140 S${value}`);
    else await this.#gcode(`M141 S${value}`);
  }

  async sendGcode(lines) {
    const replies = [];
    for (const l of lines) replies.push(await this.#gcode(l));
    return replies.filter(Boolean).join('\n') || 'ok';
  }
}
