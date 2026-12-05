import tls from 'node:tls';
import { MoonrakerBackend } from './moonraker.js';
import { OctoPrintBackend } from './octoprint.js';
import { PrusaLinkBackend } from './prusalink.js';
import { DuetBackend } from './duet.js';
import { BambuBackend } from './bambu.js';
import { CrealityBackend } from './creality.js';
import { HostGuard, guardedFetch, json } from '../net.js';
import { connectWebSocket } from '../ws.js';

export { Unsupported } from './base.js';

const CLASSES = {
  moonraker: MoonrakerBackend,
  octoprint: OctoPrintBackend,
  prusalink: PrusaLinkBackend,
  duet: DuetBackend,
  bambu: BambuBackend,
  creality: CrealityBackend,
};

export function createBackend(printer, config) {
  return new CLASSES[printer.type](printer, config);
}

/**
 * Probe one local-network host for known printer APIs. Read-only: only GETs
 * of public info endpoints, a WebSocket handshake, and a TLS hello. No
 * credentials are sent anywhere.
 */
export async function detectPrinter(host, config) {
  const guard = new HostGuard(host, { allowRemote: config.allowRemote });
  const ip = await guard.ip();
  const base = (port) => `http://${ip.includes(':') ? `[${ip}]` : ip}:${port}`;
  const get = (url) => guardedFetch(url, { timeoutMs: 3000, maxBytes: 512 * 1024 }).catch(() => null);
  const found = [];

  const probes = [
    (async () => {
      for (const port of [7125, 80, 4408, 7130]) {
        const r = await get(`${base(port)}/server/info`);
        const j = r && json(r.body);
        if (j?.result?.klippy_state !== undefined || j?.result?.moonraker_version) {
          found.push({ type: 'moonraker', port, detail: `Moonraker ${j.result.moonraker_version || ''}, Klipper ${j.result.klippy_state}`.trim(), needs_key: false });
          return;
        }
        if (r && r.status === 401 && port === 7125) {
          found.push({ type: 'moonraker', port, detail: 'Moonraker (requires API key)', needs_key: true });
          return;
        }
      }
    })(),
    (async () => {
      const r = await get(`${base(80)}/api/version`);
      const j = r && json(r.body);
      if (j && /octoprint/i.test(j.text || '')) return void found.push({ type: 'octoprint', port: 80, detail: j.text, needs_key: true });
      const home = await get(`${base(80)}/`);
      if (home && /OctoPrint/.test(home.body.toString('utf8'))) found.push({ type: 'octoprint', port: 80, detail: 'OctoPrint web UI', needs_key: true });
      else if (home && /PrusaLink|Prusa Link/i.test(home.body.toString('utf8'))) found.push({ type: 'prusalink', port: 80, detail: 'PrusaLink web UI', needs_key: true });
    })(),
    (async () => {
      const r = await get(`${base(80)}/api/v1/info`);
      if (r && (r.status === 401 || r.status === 200) && /digest/i.test(r.headers.get('www-authenticate') || 'digest')) {
        const j = json(r.body);
        if (r.status === 401 || j?.serial !== undefined || j?.hostname !== undefined) {
          if (!found.some((f) => f.type === 'prusalink')) found.push({ type: 'prusalink', port: 80, detail: 'PrusaLink API v1', needs_key: true });
        }
      }
    })(),
    (async () => {
      const r = await get(`${base(80)}/rr_model?key=boards&flags=d1`);
      const j = r && json(r.body);
      if (j && (j.result || j.err !== undefined)) return void found.push({ type: 'duet', port: 80, detail: 'RepRapFirmware (standalone)', needs_key: false });
      const s = await get(`${base(80)}/machine/status`);
      if (s && s.status === 200 && json(s.body)?.boards) found.push({ type: 'duet', port: 80, detail: 'RepRapFirmware (SBC / DSF)', needs_key: false });
    })(),
    (async () => {
      try {
        const ws = await connectWebSocket({ host: ip, port: 9999, subprotocol: 'wsslicer', timeoutMs: 3000 });
        ws.close();
        found.push({ type: 'creality', port: 9999, detail: 'Creality stock-firmware WebSocket', needs_key: false });
      } catch {
        /* not a Creality */
      }
    })(),
    new Promise((resolve) => {
      const sock = tls.connect({ host: ip, port: 8883, rejectUnauthorized: false, timeout: 3000 }, () => {
        const cn = sock.getPeerCertificate()?.subject?.CN;
        found.push({ type: 'bambu', port: 8883, detail: cn ? `Bambu Lab MQTT, serial ${cn}` : 'MQTT over TLS (likely Bambu Lab)', serial: cn, needs_key: true });
        sock.destroy();
        resolve();
      });
      sock.on('error', () => resolve());
      sock.on('timeout', () => {
        sock.destroy();
        resolve();
      });
    }),
  ];
  await Promise.all(probes);
  const camera = await get(`${base(8080)}/?action=snapshot`);
  const hasCamera = Boolean(camera && /image\//.test(String(camera.headers.get('content-type'))));
  return { host, ip, found, mjpeg_camera_on_8080: hasCamera };
}
