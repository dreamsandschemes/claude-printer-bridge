// Network guard rails. Every byte this server sends goes through here.
//
//  * Only hosts the user configured are ever contacted (tools never accept URLs).
//  * By default those hosts must be on the local network (private / loopback /
//    link-local / CGNAT-VPN ranges). Public internet hosts need an explicit opt-in.
//  * The hostname is resolved once and the request goes to the vetted IP, so a
//    DNS answer can't swap the target after the check (DNS rebinding).
//  * Redirects are never followed, every request has a timeout, and response
//    bodies are size-capped.

import dns from 'node:dns/promises';
import net from 'node:net';

const METADATA_IPS = new Set(['169.254.169.254', '169.254.170.2', 'fd00:ec2::254']);

export function isLocalIp(ip) {
  if (METADATA_IPS.has(ip)) return false;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true; // link-local (direct cable)
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT: Tailscale / VPN
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isLocalIp(mapped[1]);
    if (lower === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // fc00::/7 unique local
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // fe80::/10 link-local
    return false;
  }
  return false;
}

export class HostGuard {
  constructor(host, { allowRemote = false } = {}) {
    if (typeof host !== 'string' || !host.trim()) throw new Error('Printer host is not configured.');
    let cleaned = host.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '').replace(/^\[|\]$/g, '');
    if (!/^[A-Za-z0-9.\-:%]+$/.test(cleaned)) throw new Error(`Invalid printer host: ${host}`);
    // "192.168.1.5:7125" or "printer.local:80" -> drop the port (ports are configured separately).
    const hostPort = /^([^:]+):\d+$/.exec(cleaned);
    if (hostPort) cleaned = hostPort[1];
    this.host = cleaned;
    this.allowRemote = allowRemote;
    this.cache = null;
  }

  async ip() {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.ip;
    let ip = this.host;
    if (!net.isIP(ip)) {
      const res = await dns.lookup(this.host);
      ip = res.address;
    }
    if (!this.allowRemote && !isLocalIp(ip)) {
      throw new Error(
        `Refusing to contact ${this.host} (${ip}): it is not a local-network address. ` +
          'If this printer really is reachable over the internet (not recommended), enable "Allow non-local printer hosts" in the extension settings.'
      );
    }
    if (METADATA_IPS.has(ip)) throw new Error('Refusing to contact a cloud metadata address.');
    this.cache = { ip, at: Date.now() };
    return ip;
  }

  async baseUrl(port, scheme = 'http') {
    const ip = await this.ip();
    const h = net.isIPv6(ip) ? `[${ip}]` : ip;
    return `${scheme}://${h}${port ? `:${port}` : ''}`;
  }
}

/**
 * fetch() with a timeout, no redirects, and a body size cap.
 * Returns { status, headers, body: Buffer }.
 */
// "No route to host" can happen once right after the server (re)starts while
// macOS sets up the app's network path; one retry a second later fixes it.
const TRANSIENT = new Set(['EHOSTUNREACH', 'ENETUNREACH']);

export function netCode(err) {
  return err?.netCode || err?.cause?.code || err?.code;
}

/** Wrap a low-level network error in a friendly message, keeping its code. */
export function netError(err) {
  if (!netCode(err)) return err;
  return Object.assign(new Error(friendlyNetError(err)), { netCode: netCode(err) });
}

/**
 * Run a connection attempt; retry once if the host was briefly unreachable.
 * Only use for steps where a failure means nothing reached the printer
 * (opening a connection, or read-only GET requests).
 */
export async function retryConnect(fn, { delayMs = 1000 } = {}) {
  try {
    return await fn();
  } catch (err) {
    if (!TRANSIENT.has(netCode(err))) throw err;
    await new Promise((r) => setTimeout(r, delayMs));
    return fn();
  }
}

export async function guardedFetch(url, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  // Commands (POST/PUT/DELETE) are never retried automatically.
  if (method === 'GET' || method === 'HEAD') return retryConnect(() => fetchOnce(url, opts));
  return fetchOnce(url, opts);
}

async function fetchOnce(url, { method = 'GET', headers = {}, body, timeoutMs = 10_000, maxBytes = 8 * 1024 * 1024, firstJpeg = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body, redirect: 'manual', signal: ctrl.signal, duplex: body && typeof body.pipe === 'function' ? 'half' : undefined });
    const chunks = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          ctrl.abort();
          throw new Error(`Response from printer exceeded ${Math.round(maxBytes / 1024 / 1024)} MB limit.`);
        }
        chunks.push(Buffer.from(value));
        if (firstJpeg) {
          const jpeg = extractFirstJpeg(Buffer.concat(chunks));
          if (jpeg) {
            ctrl.abort();
            return { status: res.status, headers: res.headers, body: jpeg, isJpeg: true };
          }
        }
      }
    }
    return { status: res.status, headers: res.headers, body: Buffer.concat(chunks) };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`Printer did not respond within ${Math.round(timeoutMs / 1000)} s.`);
    if (err.netCode || /exceeded .* MB limit/.test(err.message)) throw err;
    throw Object.assign(new Error(friendlyNetError(err)), { netCode: netCode(err) });
  } finally {
    clearTimeout(timer);
  }
}

/** Pull the first complete JPEG frame out of an MJPEG stream buffer. */
export function extractFirstJpeg(buf) {
  const start = buf.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  if (start < 0) return null;
  const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 3);
  if (end < 0) return null;
  return buf.subarray(start, end + 2);
}

export function friendlyNetError(err) {
  const code = err?.cause?.code || err?.code;
  switch (code) {
    case 'ECONNREFUSED':
      return 'Connection refused: the printer is on, but nothing is listening on that port. Check the printer type and port.';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return (
        'Printer unreachable (no route to host): check it is powered on and on the same network as this computer.' +
        (process.platform === 'darwin'
          ? ' On macOS this exact error also appears when Claude is not allowed on the local network: System Settings > Privacy & Security > Local Network > turn on Claude, then quit and reopen Claude.'
          : '')
      );
    case 'ETIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
      return 'Timed out connecting to the printer.';
    case 'ENOTFOUND':
      return 'Printer hostname could not be resolved. Try its IP address instead.';
    default:
      return err?.message || String(err);
  }
}

export function json(buf) {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}
