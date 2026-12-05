// Tiny WebSocket client (RFC 6455) over node:net. Text frames only, which is
// all the printer protocols here need. Written in-house so the server has no
// dependencies and works on any Node version >= 18.

import crypto from 'node:crypto';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { retryConnect, netError } from './net.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 16 * 1024 * 1024;

export async function connectWebSocket(opts) {
  try {
    return await retryConnect(() => connectOnce(opts));
  } catch (err) {
    throw netError(err);
  }
}

function connectOnce({ host, port, path = '/', subprotocol, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect({ host, port });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`Printer did not answer on port ${port} within ${timeoutMs / 1000} s.`));
    }, timeoutMs);
    let buf = Buffer.alloc(0);
    let upgraded = false;

    sock.on('connect', () => {
      const hostHeader = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
      const lines = [
        `GET ${path} HTTP/1.1`,
        `Host: ${hostHeader}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (subprotocol) lines.push(`Sec-WebSocket-Protocol: ${subprotocol}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });

    sock.on('error', (err) => {
      clearTimeout(timer);
      if (!upgraded) reject(err);
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (upgraded) return;
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buf.length > 16384) {
          sock.destroy();
          reject(new Error('Bad WebSocket handshake.'));
        }
        return;
      }
      const head = buf.subarray(0, end).toString('latin1');
      buf = buf.subarray(end + 4);
      const status = /^HTTP\/1\.1 (\d{3})/.exec(head);
      const accept = /sec-websocket-accept:\s*(\S+)/i.exec(head);
      const expected = crypto.createHash('sha1').update(key + GUID).digest('base64');
      clearTimeout(timer);
      if (!status || status[1] !== '101' || !accept || accept[1] !== expected) {
        sock.destroy();
        reject(new Error('The printer refused the WebSocket connection.'));
        return;
      }
      upgraded = true;
      const ws = new WsConn(sock, buf);
      resolve(ws);
    });
  });
}

class WsConn extends EventEmitter {
  constructor(sock, initial) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.closed = false;
    sock.removeAllListeners('data');
    sock.on('data', (c) => this.#onData(c));
    sock.on('close', () => {
      this.closed = true;
      this.emit('close');
    });
    sock.on('error', (e) => this.emit('error', e));
    if (initial.length) setImmediate(() => this.#onData(initial));
  }

  send(text) {
    if (this.closed) return;
    const payload = Buffer.from(text, 'utf8');
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
    this.sock.write(Buffer.concat([header, mask, masked]));
  }

  close() {
    if (this.closed) return;
    try {
      this.sock.write(Buffer.from([0x88, 0x80, 0, 0, 0, 0]));
    } catch {
      /* ignore */
    }
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 200).unref();
    this.closed = true;
  }

  #onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return this.#fail();
        len = Number(big);
        off = 10;
      }
      if (len > MAX_MESSAGE) return this.#fail();
      const maskKey = masked ? this.buf.subarray(off, off + 4) : null;
      if (masked) off += 4;
      if (this.buf.length < off + len) return;
      let payload = Buffer.from(this.buf.subarray(off, off + len));
      this.buf = this.buf.subarray(off + len);
      if (maskKey) for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i % 4];

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        // ping -> pong (masked, as required from clients)
        const mask = crypto.randomBytes(4);
        const p = Buffer.from(payload);
        for (let i = 0; i < p.length; i++) p[i] ^= mask[i % 4];
        this.sock.write(Buffer.concat([Buffer.from([0x8a, 0x80 | p.length]), mask, p]));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        this.fragments.push(payload);
        const total = this.fragments.reduce((n, f) => n + f.length, 0);
        if (total > MAX_MESSAGE) return this.#fail();
        if (fin) {
          const msg = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.emit('message', msg);
        }
      }
    }
  }

  #fail() {
    this.emit('error', new Error('WebSocket message too large.'));
    this.sock.destroy();
  }
}
