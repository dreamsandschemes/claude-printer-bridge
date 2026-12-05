// End-to-end: run the real MCP server over stdio against fake printers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockMoonraker, mockOctoPrint, mockPrusaLink, mockDuet, mockCreality, mockBambu } from './mocks.js';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'index.js');
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-state-'));

function startServer(env, { args = [], elicitation = null } = {}) {
  // Inherit the environment (Windows needs SystemRoot etc. for networking) but drop
  // any real printer settings the developer may have exported.
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PB_')));
  const proc = spawn(process.execPath, [SERVER, ...args], { env: { ...base, PB_STATE_DIR: STATE, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let id = 0;
  const elicitations = [];
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.method === 'elicitation/create') {
      elicitations.push(msg.params);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: elicitation }) + '\n');
      return;
    }
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      p(msg);
    }
  });
  let stderr = '';
  proc.stderr.on('data', (d) => (stderr += d));
  proc.on('exit', (code) => {
    // Fail fast instead of hanging if the server crashes.
    for (const [, p] of pending) p({ error: { message: `server exited (${code}): ${stderr.slice(-500)}` } });
    pending.clear();
  });
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const myId = ++id;
      pending.set(myId, resolve);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
    });
  const call = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    if (r.error) throw new Error(r.error.message);
    const text = r.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { ...r.result, text, data };
  };
  return {
    proc,
    elicitations,
    get stderr() {
      return stderr;
    },
    async init() {
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: elicitation ? { elicitation: {} } : {}, clientInfo: { name: 'test', version: '1' } });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    },
    call,
    rpc,
    stop: () => proc.kill(),
  };
}

const tokenOf = (r) => /confirm_token="([0-9a-f]+)"/.exec(r.text)?.[1];

test('Moonraker: status, files, confirmation flow, refusals, uploads, camera', async () => {
  const m = await mockMoonraker();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-up-')));
  fs.writeFileSync(path.join(dir, 'part.gcode'), 'M140 S60\nM104 S210\nG28\nG1 X5\n');
  fs.writeFileSync(path.join(dir, 'bad.gcode'), 'M104 S999\n');
  const s = startServer({ PB_PRINTER_TYPE: 'moonraker', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(m.port), PB_PRINTER_NAME: 'voron', PB_PRINTER_API_KEY: 'k123' }, { args: [dir] });
  try {
    await s.init();
    const tools = (await s.rpc('tools/list', {})).result.tools;
    const desc = Object.fromEntries(tools.map((t) => [t.name, t.description]));
    assert.match(desc.get_status, /3D printer/);
    assert.match(desc.get_status, /FIRST/);
    assert.match(desc.get_status, /don't ping/);
    assert.doesNotMatch(desc.list_printers, /Call this first/);
    const list = await s.call('list_printers');
    assert.equal(list.data.printers[0].name, 'voron');
    assert.ok(!list.text.includes('k123'), 'API key must never be echoed');

    const st = await s.call('get_status');
    assert.equal(st.data.state, 'printing');
    assert.equal(st.data.progress_pct, 25);
    assert.equal(st.data.remaining_s_estimate, 1800);
    assert.deepEqual(st.data.hotend, { temp: 219.8, target: 220 });
    assert.equal(st.data.chamber.temp, 35);
    assert.equal(st.data.layer.current, 12);
    assert.ok(m.log.every((e) => e.key === 'k123'), 'API key sent to printer');

    const files = await s.call('list_files');
    assert.equal(files.data.files[0].name, 'benchy.gcode', 'newest first');

    // Query runs without confirmation and returns the printer reply.
    const q = await s.call('send_gcode', { gcode: 'M105' });
    assert.match(q.data.reply, /T:220/);

    // Control needs a token; nothing reaches the printer before that.
    const before = m.log.filter((e) => e.url === '/printer/gcode/script').length;
    const ask = await s.call('send_gcode', { gcode: 'G28' });
    assert.match(ask.text, /CONFIRMATION REQUIRED/);
    assert.equal(m.log.filter((e) => e.url === '/printer/gcode/script').length, before);
    const t = tokenOf(ask);
    // Token is bound to the exact action.
    const wrong = await s.call('send_gcode', { gcode: 'G28 X', confirm_token: t });
    assert.ok(wrong.isError);
    const again = await s.call('send_gcode', { gcode: 'G28' });
    const ok = await s.call('send_gcode', { gcode: 'G28', confirm_token: tokenOf(again) });
    assert.deepEqual(ok.data.sent, ['G28']);
    assert.equal(JSON.parse(m.log.filter((e) => e.url === '/printer/gcode/script').at(-1).body).script, 'G28');
    // Single use.
    const replay = await s.call('send_gcode', { gcode: 'G28', confirm_token: tokenOf(again) });
    assert.ok(replay.isError);

    // Refusals never reach the printer.
    const n = m.log.length;
    for (const g of ['M500', 'RUN_SHELL_COMMAND CMD=rm', 'M104 S400', 'SET_PIN PIN=x VALUE=1']) {
      const r = await s.call('send_gcode', { gcode: g });
      assert.ok(r.isError && /Refused/.test(r.text), g);
    }
    assert.equal(m.log.length, n);
    const hot = await s.call('set_temperature', { heater: 'bed', celsius: 130 });
    assert.ok(hot.isError);

    // Cool-down / pause / e-stop need no confirmation.
    assert.ok((await s.call('cool_down')).data.ok);
    assert.ok((await s.call('pause_print')).data.ok);
    assert.ok(m.log.some((e) => e.url === '/printer/print/pause'));
    await s.call('emergency_stop');
    assert.ok(m.log.some((e) => e.url === '/printer/emergency_stop'));

    // Uploads: allowed folder only, scanned, start needs confirmation.
    const up = await s.call('upload_file', { local_path: path.join(dir, 'part.gcode') });
    assert.equal(up.data.uploaded, 'part.gcode');
    assert.equal(up.data.print_started, false);
    const bad = await s.call('upload_file', { local_path: path.join(dir, 'bad.gcode') });
    assert.ok(bad.isError && /Upload refused/.test(bad.text));
    const outside = await s.call('upload_file', { local_path: '/etc/hosts' });
    assert.ok(outside.isError);
    const startAsk = await s.call('upload_file', { local_path: path.join(dir, 'part.gcode'), start_print: true });
    assert.match(startAsk.text, /CONFIRMATION REQUIRED/);
    const started = await s.call('upload_file', { local_path: path.join(dir, 'part.gcode'), start_print: true, confirm_token: tokenOf(startAsk) });
    assert.equal(started.data.print_started, true);

    // Camera.
    const cam = await s.call('get_camera_snapshot');
    assert.equal(cam.content[0].type, 'image');
    assert.equal(cam.content[0].mimeType, 'image/jpeg');

    // Light uses the discovered LED pin.
    await s.call('set_light', { on: true });
    assert.match(JSON.parse(m.log.filter((e) => e.url === '/printer/gcode/script').at(-1).body).script, /SET_PIN PIN=LED VALUE=1/);

    // Audit log written, without secrets.
    const audit = fs.readFileSync(path.join(STATE, 'audit.log'), 'utf8');
    assert.match(audit, /"action":"send_gcode"/);
    assert.match(audit, /send_gcode_refused/);
    assert.ok(!audit.includes('k123'));
  } finally {
    s.stop();
    m.close();
  }
});

test('Elicitation: user confirms in the app UI, or declines', async () => {
  const m = await mockMoonraker();
  const yes = startServer({ PB_PRINTER_TYPE: 'moonraker', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(m.port) }, { elicitation: { action: 'accept', content: { confirm: true } } });
  const no = startServer({ PB_PRINTER_TYPE: 'moonraker', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(m.port) }, { elicitation: { action: 'decline' } });
  try {
    await yes.init();
    await no.init();
    const r = await yes.call('set_temperature', { heater: 'hotend', celsius: 200 });
    assert.equal(yes.elicitations.length, 1);
    assert.match(yes.elicitations[0].message, /Heat the hotend/);
    assert.ok(r.data.ok);
    assert.equal(JSON.parse(m.log.filter((e) => e.url === '/printer/gcode/script').at(-1).body).script, 'M104 S200');
    const count = m.log.length;
    const d = await no.call('cancel_print');
    assert.match(d.text, /did not confirm/);
    assert.equal(m.log.length, count);
  } finally {
    yes.stop();
    no.stop();
    m.close();
  }
});

test('Monitor-only mode blocks control but allows safety actions', async () => {
  const m = await mockMoonraker();
  const s = startServer({ PB_PRINTER_TYPE: 'moonraker', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(m.port), PB_READ_ONLY: 'true' });
  try {
    await s.init();
    assert.ok((await s.call('start_print', { filename: 'benchy.gcode' })).isError);
    assert.ok((await s.call('send_gcode', { gcode: 'G28' })).isError);
    assert.ok((await s.call('send_gcode', { gcode: 'M105' })).data.reply);
    assert.ok((await s.call('pause_print')).data.ok);
    assert.ok((await s.call('cool_down')).data.ok);
  } finally {
    s.stop();
    m.close();
  }
});

test('Public hosts are refused unless explicitly allowed', async () => {
  const s = startServer({ PB_PRINTER_TYPE: 'octoprint', PB_PRINTER_HOST: '8.8.8.8' });
  try {
    await s.init();
    const r = await s.call('get_status');
    assert.ok(r.isError && /not a local-network address/.test(r.text));
    const d = await s.call('detect_printer', { host: '1.1.1.1' });
    assert.ok(d.isError);
  } finally {
    s.stop();
  }
});

test('OctoPrint backend', async () => {
  const o = await mockOctoPrint();
  const s = startServer({ PB_PRINTER_TYPE: 'octoprint', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(o.port), PB_PRINTER_API_KEY: 'octokey' });
  try {
    await s.init();
    const st = await s.call('get_status');
    assert.equal(st.data.state, 'idle');
    assert.equal(st.data.bed.temp, 24);
    const f = await s.call('list_files');
    assert.deepEqual(f.data.files.map((x) => x.name), ['b.gcode', 'parts/a.gcode']);
    const ask = await s.call('start_print', { filename: 'parts/a.gcode' });
    await s.call('start_print', { filename: 'parts/a.gcode', confirm_token: tokenOf(ask) });
    const last = o.log.at(-1);
    assert.equal(last.url, '/api/files/local/parts/a.gcode');
    assert.deepEqual(JSON.parse(last.body), { command: 'select', print: true });
    const bad = await s.call('start_print', { filename: '../../etc/passwd' });
    assert.ok(bad.isError);
  } finally {
    s.stop();
    o.close();
  }
  const o2 = await mockOctoPrint();
  const wrongKey = startServer({ PB_PRINTER_TYPE: 'octoprint', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(o2.port), PB_PRINTER_API_KEY: 'nope-wrong' });
  try {
    await wrongKey.init();
    const r = await wrongKey.call('get_status');
    assert.ok(r.isError && /rejected the credentials/.test(r.text));
    assert.ok(!r.text.includes('nope-wrong'));
  } finally {
    wrongKey.stop();
    o2.close();
  }
});

test('PrusaLink backend with digest auth', async () => {
  const pl = await mockPrusaLink('secret');
  const s = startServer({ PB_PRINTER_TYPE: 'prusalink', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(pl.port), PB_PRINTER_API_KEY: 'secret' });
  try {
    await s.init();
    const st = await s.call('get_status');
    assert.equal(st.data.state, 'printing');
    assert.equal(st.data.file, 'Shape-Box.bgcode');
    assert.equal(st.data.progress_pct, 50);
    const f = await s.call('list_files');
    assert.equal(f.data.files[0].display_name, 'Shape-Box.bgcode');
    await s.call('pause_print');
    assert.ok(pl.log.some((e) => e.method === 'PUT' && e.url === '/api/v1/job/42/pause'));
    const g = await s.call('send_gcode', { gcode: 'M105' });
    assert.ok(g.isError && /does not allow/.test(g.text));
  } finally {
    s.stop();
    pl.close();
  }
});

test('Duet / RepRapFirmware backend', async () => {
  const d = await mockDuet();
  const s = startServer({ PB_PRINTER_TYPE: 'duet', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(d.port) });
  try {
    await s.init();
    const st = await s.call('get_status');
    assert.equal(st.data.state, 'idle');
    assert.equal(st.data.hotend.temp, 21);
    assert.equal(st.data.bed.temp, 20.5);
    const r = await s.call('send_gcode', { gcode: 'M105' });
    assert.equal(r.data.reply, 'T:21.0 B:20.5');
  } finally {
    s.stop();
    d.close();
  }
});

test('Creality stock (K1/K1C) WebSocket backend', async () => {
  const c = await mockCreality();
  const s = startServer({ PB_PRINTER_TYPE: 'creality', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(c.port), PB_PRINTER_NAME: 'k1c' });
  try {
    await s.init();
    const st = await s.call('get_status');
    assert.equal(st.data.state, 'printing');
    assert.equal(st.data.file, 'Cube.gcode');
    assert.equal(st.data.hotend.temp, 210.5);
    assert.equal(st.data.progress_pct, 40);
    assert.equal(st.data.layer.total, 50);
    assert.ok(c.received.includes('ok'), 'heartbeat answered');

    await s.call('pause_print');
    await s.call('set_light', { on: false });
    const ask = await s.call('set_temperature', { heater: 'bed', celsius: 65 });
    await s.call('set_temperature', { heater: 'bed', celsius: 65, confirm_token: tokenOf(ask) });
    const sets = c.received.filter((t) => t.startsWith('{"method":"set"')).map((t) => JSON.parse(t).params);
    assert.deepEqual(sets, [{ pause: 1 }, { lightSw: 0 }, { bedTempControl: { num: 0, val: 65 } }]);

    // Start print: only files present on the printer with safe names.
    const ok = await s.call('start_print', { filename: 'Cube.gcode' });
    await s.call('start_print', { filename: 'Cube.gcode', confirm_token: tokenOf(ok) });
    assert.ok(c.received.some((t) => t.includes('"opGcodeFile":"printprt:/usr/data/printer_data/gcodes/Cube.gcode"')));
    const missing = await s.call('start_print', { filename: 'Nope.gcode', confirm_token: tokenOf(await s.call('start_print', { filename: 'Nope.gcode' })) });
    assert.ok(missing.isError && /not in the printer's file list/.test(missing.text));
    const evil = await s.call('start_print', { filename: 'evil";reboot;".gcode' });
    assert.ok(evil.isError);

    const up = await s.call('upload_file', { local_path: '/tmp/x.gcode' });
    assert.ok(up.isError);

    // Shell metacharacters never reach the Creality socket, even in "harmless" messages.
    const sent = c.received.length;
    const inj = await s.call('send_gcode', { gcode: 'M117 $(reboot)' });
    assert.ok(inj.isError && /may only contain/.test(inj.text));
    assert.equal(c.received.length, sent);
  } finally {
    s.stop();
    c.close();
  }
});

test('Bambu Lab LAN (MQTT) backend', async () => {
  const b = await mockBambu();
  const s = startServer({ PB_PRINTER_TYPE: 'bambu', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(b.port), PB_PRINTER_API_KEY: b.code, PB_PRINTER_SERIAL: b.serial, PB_TEST_PLAIN_MQTT: '1' });
  try {
    await s.init();
    const st = await s.call('get_status');
    assert.equal(b.received.connect.user, 'bblp');
    assert.equal(st.data.state, 'printing');
    assert.equal(st.data.progress_pct, 33);
    assert.equal(st.data.remaining_s_estimate, 47 * 60);
    assert.equal(st.data.file, 'Plate 1');
    await s.call('pause_print');
    const last = b.received.published.at(-1);
    assert.equal(last.topic, `device/${b.serial}/request`);
    assert.equal(last.msg.print.command, 'pause');
    const ask = await s.call('send_gcode', { gcode: 'M140 S60' });
    await s.call('send_gcode', { gcode: 'M140 S60', confirm_token: tokenOf(ask) });
    assert.equal(b.received.published.at(-1).msg.print.param, 'M140 S60\n');
  } finally {
    s.stop();
    b.close();
  }
  const b2 = await mockBambu();
  const bad = startServer({ PB_PRINTER_TYPE: 'bambu', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(b2.port), PB_PRINTER_API_KEY: 'wrong', PB_PRINTER_SERIAL: b2.serial, PB_TEST_PLAIN_MQTT: '1' });
  try {
    await bad.init();
    const r = await bad.call('get_status');
    assert.ok(r.isError && /access code/.test(r.text));
  } finally {
    bad.stop();
    b2.close();
  }
});

test('Multi-printer config file', async () => {
  const m = await mockMoonraker();
  const c = await mockCreality();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-multi-')), 'my-printers.json');
  fs.writeFileSync(file, JSON.stringify({ default_printer: 'k1c', printers: [{ name: 'k1c', type: 'creality', host: '127.0.0.1', port: c.port }, { name: 'voron', type: 'moonraker', host: '127.0.0.1', port: m.port, api_key_env: 'VORON_KEY' }] }), { mode: 0o600 });
  const s = startServer({ PB_CONFIG_FILE: file, VORON_KEY: 'vk' });
  try {
    await s.init();
    const l = await s.call('list_printers');
    assert.deepEqual(l.data.printers.map((p) => p.name), ['k1c', 'voron']);
    assert.equal(l.data.default_printer, 'k1c');
    assert.match(l.data.printers[0].camera, /auto-detected/);
    assert.equal((await s.call('get_status')).data.type, 'creality');
    assert.equal((await s.call('get_status', { printer: 'Voron' })).data.type, 'moonraker');
    assert.ok(m.log.every((e) => e.key === 'vk'));
    assert.ok((await s.call('get_status', { printer: 'nope' })).isError);
  } finally {
    s.stop();
    m.close();
    c.close();
  }
});

test('Creality: error codes as seen on a real K1C (AI foreign-object pause, then stopped)', async () => {
  for (const [st, expectState, active] of [[5, 'paused', true], [4, 'stopped', false], [1, 'printing', false]]) {
    const c = await mockCreality({ printFileName: '/usr/data/printer_data/gcodes/xmas tree.gcode', printProgress: 0, state: st, err: { errcode: 101, key: 104 }, withSelfTest: 1 });
    const s = startServer({ PB_PRINTER_TYPE: 'creality', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(c.port) });
    try {
      await s.init();
      const r = await s.call('get_status');
      assert.equal(r.data.state, expectState);
      assert.match(r.data.error.meaning, /Foreign object/);
      assert.equal(r.data.error.active, active);
    } finally {
      s.stop();
      c.close();
    }
  }
});

test('Shared printers file: read by default, merged with app settings, stricter limits win', async () => {
  const c = await mockCreality();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-shared-'));
  const uploads = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-up2-')));
  fs.writeFileSync(
    path.join(dir, 'printers.json'),
    JSON.stringify({ printers: [{ name: 'k1c', type: 'K1C', host: '127.0.0.1', port: c.port }], upload_dirs: [uploads], limits: { max_bed_temp: 100, max_hotend_temp: 310 } }),
    { mode: 0o600 }
  );
  // 1) Claude Code plugin: no app settings at all -> the file alone configures it.
  const code = startServer({ PB_STATE_DIR: dir });
  // 2) Claude Desktop: the same printer also in app settings, with looser/tighter caps.
  const desk = startServer({ PB_STATE_DIR: dir, PB_PRINTER_NAME: 'k1c', PB_PRINTER_TYPE: 'creality', PB_PRINTER_HOST: '127.0.0.1', PB_PRINTER_PORT: String(c.port), PB_MAX_BED_TEMP: '120', PB_MAX_HOTEND_TEMP: '280' });
  try {
    await code.init();
    await desk.init();
    const a = (await code.call('list_printers')).data;
    assert.deepEqual(a.printers.map((p) => [p.name, p.type]), [['k1c', 'creality']]);
    assert.equal(a.printers_file, path.join(dir, 'printers.json'));
    assert.deepEqual(a.upload_folders, [uploads]);
    assert.equal(a.limits_celsius.bed, 100);
    assert.equal(a.limits_celsius.hotend, 310);
    assert.equal((await code.call('get_status')).data.state, 'printing');

    const b = (await desk.call('list_printers')).data;
    assert.equal(b.printers.length, 1, 'same printer in settings and file is listed once');
    assert.equal(b.setup_warnings, undefined);
    assert.equal(b.limits_celsius.bed, 100, 'file tightens the app setting');
    assert.equal(b.limits_celsius.hotend, 280, 'app setting tightens the file');
    const hot = await desk.call('set_temperature', { heater: 'bed', celsius: 110 });
    assert.ok(hot.isError && /100/.test(hot.text));
  } finally {
    code.stop();
    desk.stop();
    c.close();
  }
});

test('Claude Code plugin config has no hard-coded values that would override the printers file', () => {
  const mcp = JSON.parse(fs.readFileSync(path.join(path.dirname(SERVER), '..', '.mcp.json'), 'utf8'));
  for (const [k, v] of Object.entries(mcp.mcpServers['printer-bridge'].env)) assert.equal(v, `\${${k}:-}`, k);
});
