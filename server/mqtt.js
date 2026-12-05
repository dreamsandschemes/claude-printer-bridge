// Minimal MQTT 3.1.1 client (QoS 0 only) over TLS, for Bambu Lab LAN mode.
// Bambu printers use a self-signed certificate, so instead of trusting any
// certificate we pin the first one we see (trust-on-first-use) and check that
// its common name matches the printer's serial number.

import tls from 'node:tls';
import net from 'node:net';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { checkPin } from './state.js';
import { retryConnect, netError } from './net.js';

const MAX_PACKET = 8 * 1024 * 1024;

function str(s) {
  const b = Buffer.from(s, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
}

function remainingLength(n) {
  const out = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}

function packet(type, body) {
  return Buffer.concat([Buffer.from([type]), remainingLength(body.length), body]);
}

export class MqttClient extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.packetId = 1;
    sock.on('data', (c) => this.#onData(c));
    sock.on('close', () => this.emit('close'));
    sock.on('error', (e) => this.emit('error', e));
  }

  static async connect(opts) {
    try {
      return await retryConnect(() => MqttClient.connectOnce(opts));
    } catch (err) {
      throw netError(err);
    }
  }

  static connectOnce({ host, port = 8883, username, password, clientId, serial, pinId, timeoutMs = 8000, insecurePlainTcp = false }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? reject(err) : resolve(val);
      };
      const onSocket = (sock) => {
        const client = new MqttClient(sock);
        client.once('connack', (rc) => {
          if (rc === 0) done(null, client);
          else {
            sock.destroy();
            done(new Error(rc === 4 || rc === 5 ? 'The printer rejected the access code. Check the LAN access code on the printer screen (it changes when LAN mode is toggled).' : `MQTT connection refused (code ${rc}).`));
          }
        });
        client.once('error', (e) => done(e));
        const flags = 0x02 | (username ? 0x80 : 0) | (password ? 0x40 : 0);
        const varHeader = Buffer.concat([str('MQTT'), Buffer.from([0x04, flags, 0x00, 0x3c])]);
        const payload = Buffer.concat([str(clientId), username ? str(username) : Buffer.alloc(0), password ? str(password) : Buffer.alloc(0)]);
        sock.write(packet(0x10, Buffer.concat([varHeader, payload])));
      };
      const timer = setTimeout(() => done(new Error('Printer did not answer on the MQTT port. Is LAN mode enabled?')), timeoutMs);

      if (insecurePlainTcp) {
        // Only used by the test suite against a local mock broker.
        const sock = net.connect({ host, port }, () => onSocket(sock));
        sock.on('error', (e) => done(e));
        return;
      }
      const sock = tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host }, () => {
        const cert = sock.getPeerCertificate();
        if (!cert || !cert.fingerprint256) {
          sock.destroy();
          return done(new Error('Printer presented no TLS certificate.'));
        }
        const cn = cert.subject && cert.subject.CN;
        if (serial && cn && cn.toUpperCase() !== serial.toUpperCase()) {
          sock.destroy();
          return done(new Error(`The device at this address identifies as "${cn}", not serial ${serial}. Refusing to send the access code to it.`));
        }
        const pinError = checkPin(pinId, cert.fingerprint256);
        if (pinError) {
          sock.destroy();
          return done(new Error(pinError));
        }
        onSocket(sock);
      });
      sock.on('error', (e) => done(e));
    });
  }

  subscribe(topic) {
    const id = this.packetId++ & 0xffff || 1;
    const idb = Buffer.alloc(2);
    idb.writeUInt16BE(id);
    this.sock.write(packet(0x82, Buffer.concat([idb, str(topic), Buffer.from([0x00])])));
  }

  publish(topic, message) {
    const payload = Buffer.from(typeof message === 'string' ? message : JSON.stringify(message), 'utf8');
    this.sock.write(packet(0x30, Buffer.concat([str(topic), payload])));
  }

  end() {
    try {
      this.sock.write(Buffer.from([0xe0, 0x00]));
    } catch {
      /* ignore */
    }
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 200).unref();
  }

  #onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 2) return;
      let mult = 1;
      let len = 0;
      let i = 1;
      let byte;
      do {
        if (i >= this.buf.length) return;
        byte = this.buf[i++];
        len += (byte & 0x7f) * mult;
        mult *= 128;
        if (mult > 128 ** 4) return this.#fail('Malformed MQTT packet.');
      } while (byte & 0x80);
      if (len > MAX_PACKET) return this.#fail('MQTT packet too large.');
      if (this.buf.length < i + len) return;
      const type = this.buf[0];
      const body = this.buf.subarray(i, i + len);
      this.buf = this.buf.subarray(i + len);
      const kind = type >> 4;
      if (kind === 2) this.emit('connack', body[1]);
      else if (kind === 3) {
        const qos = (type >> 1) & 0x03;
        const tlen = body.readUInt16BE(0);
        const topic = body.subarray(2, 2 + tlen).toString('utf8');
        const start = 2 + tlen + (qos > 0 ? 2 : 0);
        this.emit('message', topic, body.subarray(start).toString('utf8'));
      }
    }
  }

  #fail(msg) {
    this.emit('error', new Error(msg));
    this.sock.destroy();
  }
}

export function randomClientId() {
  return `claude-pb-${crypto.randomBytes(4).toString('hex')}`;
}
