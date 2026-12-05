// Fake printers for tests. Each records what it received.
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';

function listen(server) {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
}

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

export async function mockMoonraker() {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const b = await body(req);
    log.push({ method: req.method, url: req.url, body: b, key: req.headers['x-api-key'] });
    const send = (o) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(o));
    };
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/printer/objects/list') return send({ result: { objects: ['webhooks', 'extruder', 'heater_bed', 'print_stats', 'output_pin LED', 'temperature_sensor chamber_temp'] } });
    if (u.pathname === '/printer/objects/query')
      return send({
        result: {
          status: {
            webhooks: { state: 'ready', state_message: 'Printer is ready' },
            print_stats: { state: 'printing', filename: 'benchy.gcode', print_duration: 600, info: { current_layer: 12, total_layer: 100 } },
            extruder: { temperature: 219.8, target: 220 },
            heater_bed: { temperature: 60.1, target: 60 },
            display_status: { progress: 0.25 },
            toolhead: { position: [100, 100, 2.4, 50], homed_axes: 'xyz' },
            'temperature_sensor chamber_temp': { temperature: 35 },
          },
        },
      });
    if (u.pathname === '/server/files/list') return send({ result: [{ path: 'old.gcode', modified: 1000, size: 10 }, { path: 'benchy.gcode', modified: 2000, size: 20 }] });
    if (u.pathname === '/server/gcode_store') return send({ result: { gcode_store: [{ message: 'ok T:220 /220 B:60 /60', time: Date.now() / 1000, type: 'response' }] } });
    if (u.pathname === '/server/files/upload') return send({ item: { path: 'part.gcode' }, print_started: b.includes('name="print"\r\n\r\ntrue') });
    if (u.pathname === '/server/webcams/list') return send({ result: { webcams: [{ snapshot_url: `http://127.0.0.1:${server.address().port}/snap.jpg` }] } });
    if (u.pathname === '/snap.jpg') {
      res.setHeader('content-type', 'image/jpeg');
      return res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]));
    }
    if (u.pathname === '/redirect') {
      res.statusCode = 302;
      res.setHeader('location', 'http://8.8.8.8/');
      return res.end();
    }
    send({ result: 'ok' });
  });
  const port = await listen(server);
  return { port, log, close: () => server.close() };
}

export async function mockOctoPrint(apiKey = 'octokey') {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const b = await body(req);
    log.push({ method: req.method, url: req.url, body: b });
    if (req.headers['x-api-key'] !== apiKey) {
      res.statusCode = 403;
      return res.end('Forbidden');
    }
    const send = (o, code = 200) => {
      res.statusCode = code;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(o));
    };
    if (req.url === '/api/printer') return send({ temperature: { tool0: { actual: 25, target: 0 }, bed: { actual: 24, target: 0 } }, state: { text: 'Operational', flags: { ready: true, operational: true } } });
    if (req.url === '/api/job') {
      if (req.method === 'POST') return send({}, 204);
      return send({ job: { file: { name: null } }, progress: { completion: null } });
    }
    if (req.url.startsWith('/api/files/local?')) return send({ files: [{ type: 'folder', children: [{ type: 'machinecode', path: 'parts/a.gcode', size: 5, date: 10 }] }, { type: 'machinecode', path: 'b.gcode', size: 6, date: 20 }] });
    if (req.method === 'POST') return send({}, 204);
    send({});
  });
  const port = await listen(server);
  return { port, log, close: () => server.close() };
}

export async function mockPrusaLink(password = 'secret') {
  const log = [];
  const realm = 'Printer API';
  const nonce = crypto.randomBytes(8).toString('hex');
  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
  const server = http.createServer(async (req, res) => {
    const b = await body(req);
    const auth = req.headers.authorization || '';
    const f = Object.fromEntries([...auth.matchAll(/(\w+)="?([^",]*)"?/g)].map((m) => [m[1], m[2]]));
    const expected = md5(`${md5(`maker:${realm}:${password}`)}:${nonce}:${md5(`${req.method}:${f.uri}`)}`);
    if (!auth.startsWith('Digest') || f.response !== expected || f.uri !== req.url) {
      res.statusCode = 401;
      res.setHeader('www-authenticate', `Digest realm="${realm}", nonce="${nonce}"`);
      return res.end();
    }
    log.push({ method: req.method, url: req.url, body: b, headers: req.headers });
    const send = (o, code = 200) => {
      res.statusCode = code;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(o));
    };
    if (req.url === '/api/v1/status') return send({ printer: { state: 'PRINTING', temp_nozzle: 215, target_nozzle: 215, temp_bed: 60, target_bed: 60, axis_z: 3.2 }, job: { id: 42, progress: 50, time_remaining: 1200, time_printing: 1200 } });
    if (req.url === '/api/v1/job') return send({ file: { display_name: 'Shape-Box.bgcode' } });
    if (req.url === '/api/v1/storage') return send({ storage_list: [{ path: '/usb', available: true, read_only: false }] });
    if (req.url === '/api/v1/files/usb') return send({ children: [{ type: 'PRINT_FILE', name: 'SHAPE~1.BGC', display_name: 'Shape-Box.bgcode', size: 1, m_timestamp: 5 }] });
    send({}, 204);
  });
  const port = await listen(server);
  return { port, log, close: () => server.close() };
}

export async function mockDuet() {
  const log = [];
  let lastReply = '';
  const server = http.createServer(async (req, res) => {
    await body(req);
    log.push({ method: req.method, url: req.url });
    const u = new URL(req.url, 'http://x');
    const send = (o) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(o));
    };
    if (u.pathname === '/rr_connect') return send({ err: 0, sessionKey: 1234 });
    if (u.pathname === '/rr_gcode') {
      lastReply = u.searchParams.get('gcode') === 'M105' ? 'T:21.0 B:20.5' : '';
      return send({ buff: 255 });
    }
    if (u.pathname === '/rr_reply') return res.end(lastReply);
    if (u.pathname === '/rr_model') {
      const key = u.searchParams.get('key');
      const r = {
        state: { status: 'idle' },
        heat: { heaters: [{ current: 20.5, active: 0, state: 'off' }, { current: 21, active: 0, state: 'off' }], bedHeaters: [0] },
        job: { file: {} },
        tools: [{ heaters: [1] }],
        move: { axes: [{ userPosition: 0 }, { userPosition: 0 }, { userPosition: 5 }] },
      }[key];
      return send({ key, flags: 'd99vno', result: r });
    }
    send({});
  });
  const port = await listen(server);
  return { port, log, close: () => server.close() };
}

/** Fake Creality K1 WebSocket server (port 9999 protocol). */
export async function mockCreality(objects = { printFileName: '/usr/data/printer_data/gcodes/Cube.gcode', printProgress: 40, state: 1, printLeftTime: 900, layer: 20, TotalLayer: 50, err: { errcode: 0 } }) {
  const received = [];
  const server = http.createServer();
  server.on('upgrade', (req, sock) => {
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol']}\r\n\r\n`);
    const sendText = (t) => {
      const p = Buffer.from(t);
      const h = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
      sock.write(Buffer.concat([h, p]));
    };
    sendText(JSON.stringify({ ModeCode: 'heart_beat' }));
    let buf = Buffer.alloc(0);
    sock.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      while (buf.length >= 6) {
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          len = buf.readUInt16BE(2);
          off = 4;
        }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const data = Buffer.from(buf.subarray(off + 4, off + 4 + len)).map((b, i) => b ^ mask[i % 4]);
        const opcode = buf[0] & 0x0f;
        buf = buf.subarray(off + 4 + len);
        if (opcode === 8) return sock.end();
        const text = Buffer.from(data).toString('utf8');
        received.push(text);
        if (text === 'ok') continue;
        const msg = JSON.parse(text);
        if (msg.method === 'get' && msg.params.ReqPrinterPara) sendText(JSON.stringify({ nozzleTemp: '210.5', targetNozzleTemp: '210', bedTemp0: '55', targetBedTemp0: '55', model: 'K1C', lightSw: 1 }));
        if (msg.method === 'get' && msg.params.reqPrintObjects) sendText(JSON.stringify(objects));
        if (msg.method === 'get' && msg.params.reqGcodeFile) sendText(JSON.stringify({ retGcodeFileInfo2: [{ path: '/usr/data/printer_data/gcodes', name: 'Cube.gcode', file_size: 100 }, { path: '/usr/data/printer_data/gcodes', name: 'evil";reboot;".gcode' }] }));
      }
    });
    sock.on('error', () => {});
  });
  const port = await listen(server);
  return { port, received, close: () => server.close() };
}

/** Fake Bambu MQTT broker (plain TCP; tests set PB_TEST_PLAIN_MQTT=1). */
export async function mockBambu(serial = '01P00A123456789', code = '12345678') {
  const received = { connect: null, published: [] };
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    const sendPublish = (topic, obj) => {
      const t = Buffer.from(topic);
      const p = Buffer.from(JSON.stringify(obj));
      const bodyLen = 2 + t.length + p.length;
      const rl = [];
      let n = bodyLen;
      do {
        let b = n % 128;
        n = Math.floor(n / 128);
        if (n) b |= 128;
        rl.push(b);
      } while (n);
      const tl = Buffer.alloc(2);
      tl.writeUInt16BE(t.length);
      sock.write(Buffer.concat([Buffer.from([0x30, ...rl]), tl, t, p]));
    };
    sock.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      for (;;) {
        if (buf.length < 2) return;
        let len = 0, mult = 1, i = 1, b;
        do {
          b = buf[i++];
          len += (b & 127) * mult;
          mult *= 128;
        } while (b & 128);
        if (buf.length < i + len) return;
        const type = buf[0] >> 4;
        const pkt = buf.subarray(i, i + len);
        buf = buf.subarray(i + len);
        if (type === 1) {
          // CONNECT: skip protocol name(6) level(1) flags(1) keepalive(2)
          let o = 10;
          const rd = () => {
            const l = pkt.readUInt16BE(o);
            const s = pkt.subarray(o + 2, o + 2 + l).toString();
            o += 2 + l;
            return s;
          };
          const clientId = rd();
          const user = rd();
          const pass = rd();
          received.connect = { clientId, user, pass };
          sock.write(Buffer.from([0x20, 2, 0, user === 'bblp' && pass === code ? 0 : 5]));
        } else if (type === 8) {
          sock.write(Buffer.from([0x90, 3, pkt[0], pkt[1], 0]));
        } else if (type === 3) {
          const tl = pkt.readUInt16BE(0);
          const topic = pkt.subarray(2, 2 + tl).toString();
          const msg = JSON.parse(pkt.subarray(2 + tl).toString());
          received.published.push({ topic, msg });
          if (msg.pushing?.command === 'pushall') {
            sendPublish(`device/${serial}/report`, { print: { gcode_state: 'RUNNING', mc_percent: 33, mc_remaining_time: 47, nozzle_temper: 219.5, nozzle_target_temper: 220, bed_temper: 55, bed_target_temper: 55, layer_num: 10, total_layer_num: 30, subtask_name: 'Plate 1' } });
          }
        } else if (type === 14) {
          sock.end();
        }
      }
    });
    sock.on('error', () => {});
  });
  const port = await listen(server);
  return { port, received, serial, code, close: () => server.close() };
}
