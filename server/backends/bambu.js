// Bambu Lab printers in LAN mode (X1/X1C/X1E, P1P/P1S, A1/A1 mini, H2D).
// Local MQTT over TLS on port 8883, user "bblp", password = LAN access code.
// Note: recent Bambu firmware only accepts third-party control commands when
// "LAN Only Mode" plus "Developer Mode" are enabled on the printer. Status
// reading usually works in plain LAN mode.

import { Backend, round } from './base.js';
import { MqttClient, randomClientId } from '../mqtt.js';

const DEV_MODE_HINT = 'If the printer ignores commands, enable LAN Only Mode and Developer Mode on the printer (Settings > Network); newer Bambu firmware blocks third-party control otherwise.';

export class BambuBackend extends Backend {
  get typeLabel() {
    return 'Bambu Lab';
  }

  async #session(fn) {
    if (!this.p.serial) throw new Error('Bambu printers need the serial number in the settings (printer screen: Settings > Device).');
    if (!this.p.apiKey) throw new Error('Bambu printers need the LAN access code in the settings (printer screen: Settings > Network/WLAN).');
    const ip = await this.guard.ip();
    const client = await MqttClient.connect({
      host: ip,
      port: this.p.port,
      username: 'bblp',
      password: this.p.apiKey,
      clientId: randomClientId(),
      serial: this.p.serial,
      pinId: `bambu:${this.p.serial}`,
      insecurePlainTcp: process.env.PB_TEST_PLAIN_MQTT === '1' && ip === '127.0.0.1', // test suite only
    });
    try {
      client.subscribe(`device/${this.p.serial}/report`);
      return await fn(client);
    } finally {
      client.end();
    }
  }

  #request(client, payload) {
    client.publish(`device/${this.p.serial}/request`, payload);
  }

  async #report(waitMs = 5000) {
    return this.#session(
      (client) =>
        new Promise((resolve, reject) => {
          const merged = {};
          const timer = setTimeout(() => (Object.keys(merged).length ? resolve(merged) : reject(new Error('The printer did not send a status report.'))), waitMs);
          client.on('message', (_topic, text) => {
            let msg;
            try {
              msg = JSON.parse(text);
            } catch {
              return;
            }
            if (msg.print) Object.assign(merged, msg.print);
            if (msg.print && msg.print.gcode_state !== undefined && msg.print.nozzle_temper !== undefined) {
              clearTimeout(timer);
              resolve(merged);
            }
          });
          client.on('error', (e) => {
            clearTimeout(timer);
            reject(e);
          });
          this.#request(client, { pushing: { sequence_id: '0', command: 'pushall' } });
        })
    );
  }

  async #command(payload) {
    await this.#session(async (client) => {
      this.#request(client, payload);
      await new Promise((r) => setTimeout(r, 800));
    });
  }

  async status() {
    const r = await this.#report();
    const state = { IDLE: 'idle', PREPARE: 'preparing', RUNNING: 'printing', PAUSE: 'paused', FINISH: 'finished', FAILED: 'failed', SLICING: 'slicing' }[r.gcode_state] || String(r.gcode_state || 'unknown').toLowerCase();
    return {
      state,
      hotend: { temp: round(r.nozzle_temper), target: round(r.nozzle_target_temper) },
      bed: { temp: round(r.bed_temper), target: round(r.bed_target_temper) },
      chamber: r.chamber_temper != null ? { temp: round(r.chamber_temper) } : undefined,
      file: r.subtask_name || r.gcode_file || undefined,
      progress_pct: r.mc_percent ?? undefined,
      remaining_s_estimate: r.mc_remaining_time != null ? r.mc_remaining_time * 60 : undefined,
      layer: r.layer_num != null ? { current: r.layer_num, total: r.total_layer_num } : undefined,
      error_code: r.print_error || undefined,
      health_alerts: Array.isArray(r.hms) && r.hms.length ? r.hms.map((h) => ({ attr: h.attr, code: h.code })) : undefined,
      light: Array.isArray(r.lights_report) ? r.lights_report.find((l) => l.node === 'chamber_light')?.mode : undefined,
    };
  }

  async pause() {
    await this.#command({ print: { sequence_id: '0', command: 'pause' } });
    return DEV_MODE_HINT;
  }

  async resume() {
    await this.#command({ print: { sequence_id: '0', command: 'resume' } });
    return DEV_MODE_HINT;
  }

  async cancel() {
    await this.#command({ print: { sequence_id: '0', command: 'stop' } });
    return DEV_MODE_HINT;
  }

  async emergencyStop() {
    await this.#command({ print: { sequence_id: '0', command: 'stop' } });
    return 'Stop command sent (Bambu has no separate network emergency stop). If anything is still moving or heating, switch the printer off at the power switch.';
  }

  async setTemperature(kind, value) {
    if (kind === 'chamber') this.unsupported('Chamber heating');
    const code = kind === 'hotend' ? `M104 S${value}` : `M140 S${value}`;
    await this.#command({ print: { sequence_id: '0', command: 'gcode_line', param: `${code}\n` } });
    return DEV_MODE_HINT;
  }

  async sendGcode(lines) {
    await this.#command({ print: { sequence_id: '0', command: 'gcode_line', param: lines.join('\n') + '\n' } });
    return `Sent. Bambu printers do not return G-code replies over MQTT. ${DEV_MODE_HINT}`;
  }

  async setLight(on) {
    await this.#command({ system: { sequence_id: '0', command: 'ledctrl', led_node: 'chamber_light', led_mode: on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 } });
  }

  async listFiles() {
    this.unsupported('Listing files', 'Bambu stores files behind an encrypted FTP service that this extension does not use. Use Bambu Studio / OrcaSlicer to send files.');
  }

  async upload() {
    this.unsupported('Uploading files', 'Use Bambu Studio or OrcaSlicer "Send"/"Print" to transfer .3mf files.');
  }

  async startPrint() {
    this.unsupported('Starting a print', 'Start the job from Bambu Studio / OrcaSlicer or the printer screen; then Claude can monitor, pause and stop it.');
  }
}
