// Klipper via Moonraker. Covers rooted Creality K1/K1C/K1 Max/Ender 3 V3,
// Sonic Pad, Voron, Sovol SV06+/SV07/SV08, Elegoo Neptune 4, Qidi, RatRig,
// Anycubic Kobra (Kobra OS) and any printer running Mainsail or Fluidd.

import { Backend, round, multipart } from './base.js';

export class MoonrakerBackend extends Backend {
  get typeLabel() {
    return 'Klipper/Moonraker';
  }

  authHeaders() {
    return this.p.apiKey ? { 'X-Api-Key': this.p.apiKey } : {};
  }

  async #objects() {
    if (!this._objects) {
      const r = await this.request('GET', '/printer/objects/list');
      this._objects = r.result?.objects || [];
    }
    return this._objects;
  }

  async #chamberObject() {
    const objs = await this.#objects();
    return objs.find((o) => /^(heater_generic|temperature_sensor|temperature_fan) .*(chamber|box|enclosure)/i.test(o));
  }

  async status() {
    const want = ['webhooks', 'print_stats', 'extruder', 'heater_bed', 'virtual_sdcard', 'display_status', 'toolhead'];
    let chamber;
    try {
      chamber = await this.#chamberObject();
    } catch {
      /* Klipper not ready */
    }
    if (chamber) want.push(chamber);
    const q = want.map(encodeURIComponent).join('&');
    let r;
    try {
      r = await this.request('GET', `/printer/objects/query?${q}`);
    } catch (err) {
      const info = await this.request('GET', '/printer/info').catch(() => null);
      if (info?.result) {
        return { state: info.result.state, message: info.result.state_message, note: 'Klipper is not ready, so live values are unavailable.' };
      }
      throw err;
    }
    const s = r.result?.status || {};
    const ps = s.print_stats || {};
    const klipperState = s.webhooks?.state;
    const progress = s.display_status?.progress ?? s.virtual_sdcard?.progress ?? null;
    const elapsed = ps.print_duration ?? null;
    let remaining = null;
    if (progress && progress > 0.01 && elapsed) remaining = Math.max(0, Math.round(elapsed / progress - elapsed));
    const out = {
      state: klipperState && klipperState !== 'ready' ? klipperState : ps.state || 'unknown',
      message: s.webhooks?.state_message || ps.message || s.display_status?.message || undefined,
      hotend: { temp: round(s.extruder?.temperature), target: round(s.extruder?.target) },
      bed: s.heater_bed ? { temp: round(s.heater_bed.temperature), target: round(s.heater_bed.target) } : undefined,
      file: ps.filename || undefined,
      progress_pct: progress === null ? undefined : round(progress * 100),
      elapsed_s: elapsed === null ? undefined : Math.round(elapsed),
      remaining_s_estimate: remaining ?? undefined,
      layer: ps.info && ps.info.current_layer != null ? { current: ps.info.current_layer, total: ps.info.total_layer } : undefined,
      position: s.toolhead?.position ? s.toolhead.position.slice(0, 3).map((v) => round(v, 2)) : undefined,
      homed_axes: s.toolhead?.homed_axes,
      filament_used_mm: ps.filament_used ? round(ps.filament_used) : undefined,
    };
    if (chamber && s[chamber]) out.chamber = { temp: round(s[chamber].temperature), target: s[chamber].target !== undefined ? round(s[chamber].target) : undefined };
    return out;
  }

  async listFiles() {
    const r = await this.request('GET', '/server/files/list?root=gcodes');
    const files = (r.result || []).map((f) => ({ name: f.path || f.filename, size_bytes: f.size, modified: f.modified ? new Date(f.modified * 1000).toISOString() : undefined }));
    files.sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
    return files;
  }

  async upload(file, { start }) {
    const form = multipart({ root: 'gcodes', print: start ? 'true' : 'false' }, file);
    const r = await this.request('POST', '/server/files/upload', { body: form, timeoutMs: 15 * 60_000 });
    return { uploaded: r.item?.path || file.name, print_started: Boolean(r.print_started) };
  }

  async startPrint(name) {
    await this.request('POST', `/printer/print/start?filename=${encodeURIComponent(name)}`);
    return { started: name };
  }

  async pause() {
    await this.request('POST', '/printer/print/pause');
  }

  async resume() {
    await this.request('POST', '/printer/print/resume');
  }

  async cancel() {
    await this.request('POST', '/printer/print/cancel');
  }

  async emergencyStop() {
    await this.request('POST', '/printer/emergency_stop');
    return 'Klipper is now shut down. After fixing the problem, run FIRMWARE_RESTART (send_gcode) to bring it back.';
  }

  async setTemperature(kind, value) {
    if (kind === 'hotend') return this.#script(`M104 S${value}`);
    if (kind === 'bed') return this.#script(`M140 S${value}`);
    const chamber = await this.#chamberObject();
    if (!chamber || !chamber.startsWith('heater_generic ')) this.unsupported('Chamber heating', 'This printer has no controllable chamber heater.');
    return this.#script(`SET_HEATER_TEMPERATURE HEATER=${objName(chamber)} TARGET=${value}`);
  }

  async #script(script, timeoutMs = 180_000) {
    await this.request('POST', '/printer/gcode/script', {
      body: JSON.stringify({ script }),
      headers: { 'Content-Type': 'application/json' },
      timeoutMs,
    });
  }

  async sendGcode(lines) {
    const since = Date.now() / 1000 - 1;
    await this.#script(lines.join('\n'));
    let responses = [];
    try {
      const r = await this.request('GET', '/server/gcode_store?count=40');
      responses = (r.result?.gcode_store || []).filter((e) => e.type === 'response' && e.time >= since).map((e) => e.message);
    } catch {
      /* older Moonraker */
    }
    return responses.length ? responses.join('\n') : 'ok';
  }

  async setLight(on) {
    const objs = await this.#objects();
    const pin = objs.find((o) => /^output_pin .*(led|light)/i.test(o));
    if (pin) return this.#script(`SET_PIN PIN=${objName(pin)} VALUE=${on ? 1 : 0}`);
    const led = objs.find((o) => /^(led|neopixel|dotstar) .*(light|chamber|case|led)/i.test(o));
    if (led) return this.#script(`SET_LED LED=${objName(led)} RED=${on ? 1 : 0} GREEN=${on ? 1 : 0} BLUE=${on ? 1 : 0} WHITE=${on ? 1 : 0}`);
    this.unsupported('Light control', 'No light pin or LED was found in the Klipper configuration.');
  }

  async snapshot() {
    if (this.p.cameraUrl) return this.fetchImage(this.p.cameraUrl);
    const base80 = await this.guard.baseUrl(80);
    const candidates = [];
    try {
      const r = await this.request('GET', '/server/webcams/list');
      for (const cam of r.result?.webcams || []) {
        for (const u of [cam.snapshot_url, cam.stream_url]) {
          if (!u) continue;
          candidates.push(/^https?:\/\//i.test(u) ? u : base80 + (u.startsWith('/') ? u : `/${u}`));
        }
      }
    } catch {
      /* no webcam API */
    }
    candidates.push(`${base80}/webcam/?action=snapshot`, `${await this.guard.baseUrl(8080)}/?action=snapshot`, `${await this.guard.baseUrl(4408)}/webcam/?action=snapshot`);
    let lastErr;
    for (const url of candidates) {
      try {
        return await this.fetchImage(url);
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`No camera image found (${lastErr?.message || 'no webcam configured'}). Set a camera snapshot URL in the extension settings.`);
  }
}

// Object names come from the printer's config; only accept plain identifiers
// before embedding them in a command.
function objName(obj) {
  const name = obj.split(' ')[1] || '';
  if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new Error(`Unexpected Klipper object name "${name}".`);
  return name;
}
