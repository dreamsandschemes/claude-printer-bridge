import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyGcode } from '../server/safety.js';
import { isLocalIp, HostGuard, extractFirstJpeg, retryConnect, netError, guardedFetch } from '../server/net.js';
import { connectWebSocket } from '../server/ws.js';
import net from 'node:net';
import { parseFileInfoString } from '../server/backends/creality.js';
import { normalizeType } from '../server/config.js';
import { resolveUploadPath, safeRemoteName, safePrinterFilename, scanGcodeFile } from '../server/files.js';

const limits = { maxHotend: 300, maxBed: 120, maxChamber: 65 };

test('read-only queries are "query"', () => {
  for (const g of ['M105', 'M114', 'm115', 'M503', 'QUERY_ENDSTOPS', 'GET_POSITION', 'M117 Hello world', 'M105 ; temps']) {
    assert.equal(classifyGcode(g, limits).level, 'query', g);
  }
});

test('moves, heats and macros need confirmation', () => {
  for (const g of ['G28', 'G1 X10 F3000', 'M104 S200', 'M140 S60', 'PRINT_START BED=60 EXTRUDER=215', 'LOAD_FILAMENT', 'M106 S255', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=210', 'G01 X1']) {
    assert.equal(classifyGcode(g, limits).level, 'control', g);
  }
});

test('dangerous commands are blocked', () => {
  for (const g of ['M500', 'M502', 'M997', 'SAVE_CONFIG', 'RUN_SHELL_COMMAND CMD=x', 'M42 P13 S255', 'SET_PIN PIN=heater VALUE=1', 'M587 S"ssid" P"pw"', 'M552 S0', 'M551 Pnew', 'M302 P1', 'M211 S0', 'FORCE_MOVE STEPPER=stepper_x DISTANCE=50 VELOCITY=10', 'M28 evil.g', 'M260 A1 B2']) {
    const r = classifyGcode(g, limits);
    assert.equal(r.level, 'blocked', g);
    assert.ok(r.blocked.length, g);
  }
});

test('hidden second command on the same line is caught', () => {
  assert.equal(classifyGcode('G28 M500', limits).level, 'blocked');
  assert.equal(classifyGcode('N10 M500*45', limits).level, 'blocked');
  assert.equal(classifyGcode('M117 hi M500', limits).level, 'blocked');
});

test('temperature caps', () => {
  assert.equal(classifyGcode('M104 S301', limits).level, 'blocked');
  assert.equal(classifyGcode('M109 R350', limits).level, 'blocked');
  assert.equal(classifyGcode('M140 S121', limits).level, 'blocked');
  assert.equal(classifyGcode('M141 S80', limits).level, 'blocked');
  assert.equal(classifyGcode('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=150', limits).level, 'blocked');
  assert.equal(classifyGcode('PRINT_START BED=60 EXTRUDER=420', limits).level, 'blocked');
  assert.equal(classifyGcode('G10 P0 S400', limits).level, 'blocked');
  assert.equal(classifyGcode('M303 E-1 S200 C8', limits).level, 'blocked');
  assert.equal(classifyGcode('M104 S-5', limits).level, 'blocked');
  assert.equal(classifyGcode('M104 S300', limits).level, 'control');
});

test('expert mode unlocks maintenance commands but never shell/firmware/network', () => {
  assert.equal(classifyGcode('M500', limits, { expert: true }).level, 'control');
  assert.equal(classifyGcode('SAVE_CONFIG', limits, { expert: true }).level, 'control');
  for (const g of ['RUN_SHELL_COMMAND CMD=x', 'M997', 'M552 S0', 'M587 S"a" P"b"']) assert.equal(classifyGcode(g, limits, { expert: true }).level, 'blocked', g);
  assert.equal(classifyGcode('M104 S500', limits, { expert: true }).level, 'blocked');
});

test('control characters, oversize and empty input', () => {
  assert.equal(classifyGcode('G28\u0007', limits).level, 'blocked');
  assert.equal(classifyGcode('M117 ' + 'x'.repeat(400), limits).level, 'blocked');
  assert.equal(classifyGcode(Array(101).fill('G4 P1').join('\n'), limits).level, 'blocked');
  assert.equal(classifyGcode('; just a comment', limits).level, 'blocked');
});

test('network guard only allows local addresses', () => {
  for (const ip of ['192.168.1.50', '10.0.0.2', '172.16.5.5', '127.0.0.1', '169.254.3.3', '100.101.102.103', '::1', 'fe80::1', 'fd12::1', '::ffff:192.168.0.9']) assert.ok(isLocalIp(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '169.254.169.254', '2001:4860::8888', '::ffff:8.8.8.8']) assert.ok(!isLocalIp(ip), ip);
});

test('HostGuard refuses public hosts unless allowed, and odd host strings', async () => {
  await assert.rejects(new HostGuard('8.8.8.8').ip(), /not a local-network address/);
  assert.equal(await new HostGuard('8.8.8.8', { allowRemote: true }).ip(), '8.8.8.8');
  await assert.rejects(new HostGuard('169.254.169.254', { allowRemote: true }).ip(), /metadata/);
  assert.throws(() => new HostGuard('192.168.1.5@evil.com'), /Invalid/);
  assert.equal(new HostGuard('http://192.168.1.5:7125/foo').host, '192.168.1.5');
  assert.equal(new HostGuard('[fe80::1]').host, 'fe80::1');
});

test('MJPEG first frame extraction', () => {
  const frame = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const stream = Buffer.concat([Buffer.from('--boundary\r\nContent-Type: image/jpeg\r\n\r\n'), frame, Buffer.from('\r\n--boundary')]);
  assert.deepEqual(extractFirstJpeg(stream), frame);
  assert.equal(extractFirstJpeg(Buffer.from('no image')), null);
});

test('upload path restrictions and G-code file scanning', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-'));
  fs.mkdirSync(path.join(root, 'allowed'));
  const allowed = fs.realpathSync(path.join(root, 'allowed'));
  const outside = path.join(root, 'secret.gcode');
  fs.writeFileSync(outside, 'G28\n');
  fs.writeFileSync(path.join(allowed, 'good.gcode'), '; sliced\nM140 S60\nM104 S215\nG28\nG1 X10 Y10\nSET_KINEMATIC_POSITION Z=0\n');
  fs.writeFileSync(path.join(allowed, 'hot.gcode'), 'M104 S450\nG28\n');
  fs.writeFileSync(path.join(allowed, 'shell.gcode'), 'G28\nRUN_SHELL_COMMAND CMD=pwn\n');
  fs.writeFileSync(path.join(allowed, 'model.stl'), 'solid x');
  let symlinks = true;
  try {
    fs.symlinkSync(outside, path.join(allowed, 'link.gcode'));
  } catch {
    symlinks = false; // Windows without developer mode
  }

  assert.throws(() => resolveUploadPath(outside, [allowed], 100), /only be uploaded from/);
  if (symlinks) assert.throws(() => resolveUploadPath(path.join(allowed, 'link.gcode'), [allowed], 100), /only be uploaded from/);
  assert.throws(() => resolveUploadPath(path.join(allowed, '..', 'secret.gcode'), [allowed], 100), /only be uploaded from/);
  assert.throws(() => resolveUploadPath(path.join(allowed, 'model.stl'), [allowed], 100), /sliced print files/);
  assert.throws(() => resolveUploadPath(path.join(allowed, 'good.gcode'), [], 100), /No upload folders/);

  const good = resolveUploadPath(path.join(allowed, 'good.gcode'), [allowed], 100);
  const goodScan = await scanGcodeFile(good, limits);
  assert.deepEqual(goodScan.issues, []);
  assert.equal(goodScan.warnings.length, 1, 'SET_KINEMATIC_POSITION is a warning, not a block');
  assert.match((await scanGcodeFile(resolveUploadPath(path.join(allowed, 'hot.gcode'), [allowed], 100), limits)).issues[0], /line 1/);
  assert.match((await scanGcodeFile(resolveUploadPath(path.join(allowed, 'shell.gcode'), [allowed], 100), limits)).issues[0], /RUN_SHELL_COMMAND/);
});

const HIDDEN = [
  'G1 X10 M997', 'G1 X10 M104 S500', 'G28 M997', 'T0 M104 S500', 'N10 G1 X1 M997', 'G4 P1 M552 S0', // behind another command
  'M104S500', 'M997B0', 'M 104 S500', 'M 997', 'N10M104 S500', 'G1X10M104S500', 'm104s500', 'M104.0 S500', 'M104T0S500', 'M104 S+500', // spacing and number forms
  'M104 S200 S500', 'M104 S200 M140 S200', 'M104 S{250*2}', 'M104 S200:500', // repeated, combined, uncheckable values
  "SET_HEATER_TEMPERATURE HEATER=extruder TARGET='500'", 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=200 TARGET=500', 'PRINT_START EXTRUDER="500"', 'PRINT_START EXTRUDER=5e2',
];

async function scanText(text) {
  const real = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-scan-')), 't.gcode');
  fs.writeFileSync(real, text);
  return scanGcodeFile({ real, ext: '.gcode' }, limits);
}

test('forbidden commands cannot hide behind spacing, other commands or number forms', async () => {
  for (const g of HIDDEN) {
    assert.equal(classifyGcode(g, limits).level, 'blocked', `live: ${g}`);
    const r = await scanText(`G28\n${g}\nG1 X1 Y1 E.1\n`);
    assert.equal(r.issues.length, 1, `upload: ${g}`);
    assert.match(r.issues[0], /^line 2:/);
  }
});

test('upload scan checks long lines to the end, without refusing real slicer output', async () => {
  const pad = 'A=1 '.repeat(100);
  assert.equal((await scanText(`START_PRINT ${pad}EXTRUDER=500\n`)).issues.length, 1);
  assert.equal((await scanText(`G1 X1 ${' '.repeat(400)}M997\n`)).issues.length, 1);
  assert.match((await scanText(`START_PRINT ${'A=1 '.repeat(5000)}\n`)).issues[0], /longer than/);
  assert.equal((await scanText('START_PRINT NAME="a;b" EXTRUDER=500\n')).issues.length, 1, '";" inside quotes is not a comment');

  const clean = [
    '; M997 M104 S500 in a comment', 'M190 S60', 'M104 S215 T0', 'M109 S215 ; M104 S500', 'M104 S215 M140 S60', 'G28', 'G92 E0', 'M106 S255', 'M73 P0 R41', 'M204 P5000',
    'G1 X10.5 Y-3 E.04 F3000 ; travel', 'G2 X1 Y1 I.5 J-.5 E.1', 'N12 G1 X1 Y2*55', 'G10', 'M900 K0.04', 'M117 M3 bolt, layer 2', 'M486 A"M3 nut"', 'T0', 'START_PRINT BED=60 EXTRUDER=215 NOZZLE_SIZE=0.4',
    'EXCLUDE_OBJECT_DEFINE NAME=M3_bolt CENTER=1,1 POLYGON=[' + '[100.123,100.123],'.repeat(100) + '[1,1]]',
  ];
  const r = await scanText(clean.join('\n'));
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.warnings, []);
});

test('file name sanitising', () => {
  assert.equal(safeRemoteName('../../etc/my "part" v2.gcode'), 'my _part_ v2.gcode');
  assert.equal(safeRemoteName('.hidden.gcode'), 'hidden.gcode');
  assert.equal(safePrinterFilename('/folder/part.gcode'), 'folder/part.gcode');
  for (const bad of ['../x.gcode', 'a/../b.gcode', 'x";M500;".gcode', 'a\nb', 'a$(id).gcode']) assert.throws(() => safePrinterFilename(bad), undefined, bad);
});

test('Creality K1C fileInfo string format (captured from a real K1C)', () => {
  const raw = '/usr/data/printer_data/gcodes:xmas tree.stl_PLA_41m34s.gcode:3401367:0.200000:1796421660:1969:/tmp/creality/local_gcode/humbnail/xmas tree.stl_PLA_41m34s.png;/usr/data/printer_data/gcodes:Numbers Tray (06 - 10).stl_PLA_2h46m48s.gcode:11335963:0.200000:1748371574:30032:/tmp/x.png;';
  const files = parseFileInfoString(raw);
  assert.equal(files.length, 2);
  assert.deepEqual(files[0], { path: '/usr/data/printer_data/gcodes/xmas tree.stl_PLA_41m34s.gcode', size_bytes: 3401367, modified: 1796421660 });
  assert.equal(files[1].path, '/usr/data/printer_data/gcodes/Numbers Tray (06 - 10).stl_PLA_2h46m48s.gcode');
  assert.deepEqual(parseFileInfoString('garbage;;a:b'), []);
});

test('printer type accepts model and software names', () => {
  for (const [input, type] of [['K1C', 'creality'], ['k1 max', 'creality'], ['K2-Plus', 'creality'], ['Klipper', 'moonraker'], ['Mainsail', 'moonraker'], ['OctoPi', 'octoprint'], ['MK4S', 'prusalink'], ['Prusa Link', 'prusalink'], ['P1S', 'bambu'], ['A1 mini', 'bambu'], ['RRF', 'duet'], ['moonraker', 'moonraker']]) {
    assert.equal(normalizeType(input), type, input);
  }
  assert.equal(normalizeType('ender 3'), 'ender 3', 'unknown stays unknown (no guessing)');
});

test('connection retry: once for "no route to host", never for other errors', async () => {
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' });
    return 'ok';
  };
  assert.equal(await retryConnect(flaky, { delayMs: 10 }), 'ok');
  assert.equal(calls, 2);

  let refused = 0;
  await assert.rejects(retryConnect(async () => { refused++; throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); }, { delayMs: 10 }));
  assert.equal(refused, 1, 'refused connections are not retried');

  const e = netError(Object.assign(new Error('connect EHOSTUNREACH 192.168.1.5:9999'), { code: 'EHOSTUNREACH' }));
  assert.match(e.message, /Printer unreachable/);
  if (process.platform === 'darwin') assert.match(e.message, /Local Network/);
  assert.equal(e.netCode, 'EHOSTUNREACH');
});

test('WebSocket and HTTP connection errors are friendly, not raw socket errors', async () => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r)); // port now closed
  await assert.rejects(connectWebSocket({ host: '127.0.0.1', port, timeoutMs: 2000 }), /Connection refused: the printer is on/);
  await assert.rejects(guardedFetch(`http://127.0.0.1:${port}/x`, { timeoutMs: 2000 }), /Connection refused: the printer is on/);
});
