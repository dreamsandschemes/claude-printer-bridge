# 3D Printer Bridge for Claude

[![CI](https://github.com/dreamsandschemes/claude-printer-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/dreamsandschemes/claude-printer-bridge/actions/workflows/ci.yml) ![dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen) ![license: MIT](https://img.shields.io/badge/license-MIT-blue)

Talk to your 3D printer from Claude: "how's my print?", "show me the first layer", "preheat for PETG", "upload this file and start it", "pause it!". Works when the printer's own screen is broken or missing.

| What you have | Type | What works |
|---|---|---|
| Klipper + Moonraker (Mainsail/Fluidd): Voron, Sovol SV06+/SV07/SV08, Elegoo Neptune 4, Qidi, RatRig, Sonic Pad, **rooted** Creality K1/K1C/K1 Max | `moonraker` | everything |
| OctoPrint (any USB printer: Ender 3, CR-10, Prusa MK3, Anycubic, Artillery...) | `octoprint` | everything (G-code replies show in OctoPrint, not here) |
| Prusa MK4/MK4S, MK3.9, XL, MINI, Core One (PrusaLink) | `prusalink` | status, files, upload, start/pause/resume/stop (PrusaLink has no G-code or temperature API) |
| Duet / RepRapFirmware | `duet` | everything except camera auto-detect |
| Bambu Lab X1/P1/A1/H2D in LAN mode | `bambu` | status, pause/resume/stop, temperatures, G-code, light (no upload/start: use Bambu Studio/OrcaSlicer) |
| **Stock** Creality K1, K1C, K1 Max, K1 SE, K2 | `creality` | status, pause/resume/stop, temperatures, light, fans/home via G-code, file list, start a file already on the printer, camera on older firmware (no uploads: send from Creality Print/OrcaSlicer) |
| Plain Marlin over USB with no host | - | add OctoPrint or Klipper on a Raspberry Pi. Direct USB is intentionally not supported: opening the port resets most boards mid-print. |

## Install

### Claude Desktop (chat) - one click

1. Download `printer-bridge.mcpb` from the [latest release](https://github.com/dreamsandschemes/claude-printer-bridge/releases/latest) and double-click it (or Claude Desktop > Settings > Extensions > Advanced settings > Install Extension...).
2. Fill in: printer type, printer IP, and the API key / password / access code if your printer needs one (stored in your OS keychain). Choose the folder(s) Claude may upload G-code from.
3. Switch the extension **on** (Settings > Extensions > 3D Printer Bridge).
4. In a new chat: "Use detect_printer on 192.168.1.50" if you're unsure of the type, then "how's my printer?".

Claude Desktop ships its own Node.js; nothing else to install.

**macOS:** if Claude says the printer is unreachable but it's on, allow Claude under System Settings > Privacy & Security > Local Network, then quit and reopen Claude.

### Claude Code - plugin

```bash
/plugin marketplace add dreamsandschemes/claude-printer-bridge
/plugin install printer-bridge@printer-bridge
```

Configure with environment variables (shell profile, or `env` in `~/.claude/settings.json`):

| Variable | Example |
|---|---|
| `PB_PRINTER_TYPE` | `moonraker`, `octoprint`, `prusalink`, `duet`, `bambu`, `creality` |
| `PB_PRINTER_HOST` | `192.168.1.50` |
| `PB_PRINTER_API_KEY` | API key / password / Bambu access code (optional) |
| `PB_PRINTER_SERIAL` | Bambu serial |
| `PB_PRINTER_PORT`, `PB_CAMERA_URL`, `PB_PRINTER_NAME` | optional |
| `PB_UPLOAD_DIRS` | `~/Downloads:~/prints` (`;` on Windows) |
| `PB_CONFIG_FILE` | path to a multi-printer JSON file (below) |
| `PB_MAX_HOTEND_TEMP` / `PB_MAX_BED_TEMP` | `300` / `120` |
| `PB_READ_ONLY` | `true` = monitor only |

Requires Node.js 18.17 or newer. Slash commands: `/printer-status`, `/printer-setup`.

**Already using the Claude Desktop extension and Claude Code?** The extension's tools show up in Claude Code too, but Claude Code tends to check the network with its shell first. Add the skill so it goes straight to the printer tools:

```bash
mkdir -p ~/.claude/skills && cp -R skills/3d-printer ~/.claude/skills/
```

### Skill only (no install, any Claude)

Download `3d-printer.skill` from the [latest release](https://github.com/dreamsandschemes/claude-printer-bridge/releases/latest) and add it under Settings > Capabilities > Skills. It adds the printing know-how (diagnosis, materials, setup help) to Claude.ai or Claude Desktop without any software. With a shell (Claude Code) it can also drive Moonraker/OctoPrint/PrusaLink/Duet with `curl`. Without the extension it can't reach your printer from chat.

## Several printers

```json
{
  "default_printer": "k1c",
  "printers": [
    { "name": "k1c", "type": "creality", "host": "192.168.1.50" },
    { "name": "voron", "type": "moonraker", "host": "voron.local" },
    { "name": "p1s", "type": "bambu", "host": "192.168.1.70", "serial": "01P00A000000000", "api_key_env": "BAMBU_CODE" }
  ],
  "limits": { "max_hotend_temp": 300, "max_bed_temp": 110 }
}
```

Save it with `chmod 600`, and point "Printer list file" (Desktop) or `PB_CONFIG_FILE` (Code) at it. `api_key_env` keeps secrets out of the file.

## Tools

`list_printers`, `detect_printer`, `get_status`, `get_camera_snapshot`, `list_files`, `upload_file`, `start_print`, `pause_print`, `resume_print`, `cancel_print`, `set_temperature`, `cool_down`, `set_light`, `send_gcode`, `emergency_stop`.

## Safety

See [SECURITY.md](SECURITY.md). Short version: local network only, your confirmation for anything physical, hard temperature caps, dangerous G-code refused, uploads only from chosen folders and scanned, every action logged to `~/.claude-printer-bridge/audit.log`, zero third-party dependencies.

## Development

```bash
npm test                 # 22 tests against fake printers of every type
sh scripts/build.sh      # builds dist/printer-bridge.mcpb and dist/3d-printer.skill
npx @anthropic-ai/mcpb validate manifest.json   # official manifest check (passes with mcpb 2.1.2)
```

Tested against simulated printers built from each API's documented behaviour, plus real hardware:

| Printer | Firmware | Verified |
|---|---|---|
| Creality K1C (stock) | 1.3.3.46 | detect, status, file list (104 files), camera snapshot, light on/off, heating + cool-down, start print, pause (nozzle drops to standby), resume (reheats and continues), cancel, and error reporting (AI foreign-object key 104). |

Reports from other real printers are welcome.

## Contributing

Printer reports and new printer types are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately (see [SECURITY.md](SECURITY.md)).

## License

MIT. Not affiliated with Anthropic, Creality, Prusa, Bambu Lab, Duet3D, OctoPrint or Klipper.
