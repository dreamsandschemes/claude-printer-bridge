# 3D Printer Bridge for Claude

[![CI](https://github.com/dreamsandschemes/claude-printer-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/dreamsandschemes/claude-printer-bridge/actions/workflows/ci.yml) ![dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen) ![license: MIT](https://img.shields.io/badge/license-MIT-blue) [![HOL Guard](https://img.shields.io/endpoint?url=https%3A%2F%2Fhol.org%2Fapi%2Fregistry%2Fbadges%2Fplugin%3Fslug%3Ddreamsandschemes%252Fclaude-printer-bridge%26metric%3Drelease)](https://hol.org/registry/plugins/dreamsandschemes%2Fclaude-printer-bridge?utm_source=hol_marketplace&utm_medium=plugins_badge&utm_campaign=plugins&utm_content=dreamsandschemes%2Fclaude-printer-bridge)

<p align="center">
  <img src="docs/printer-bridge-demo.gif" width="320" alt="Asking Claude for print status, viewing the live camera, and controlling a 3D printer">
</p>

<p align="center"><i>Real print, real printer: a Creality K1C running a gingerbread house.</i></p>

<p align="center">
  <img src="docs/real-k1c-demo.gif" width="540" alt="Phone video: asking Claude Desktop how the print is going next to a real Creality K1C; Claude uses 3D Printer Bridge, reports progress and temperatures, and shows a live camera snapshot">
</p>

<p align="center"><i>Real phone footage, not a mockup: Claude Desktop checking a K1C mid-print through 3D Printer Bridge (the tool-loading wait is sped up 3×).</i></p>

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

**Which one do I need?** Each Claude app has its own install. Use the ones for the apps you use; they share one printers file, so you set your printer up once.

| You use... | Install | Gets you |
|---|---|---|
| Claude Desktop **chat** | the `.mcpb` extension | printer tools in chats |
| Claude **Code** (Desktop Code tab or terminal) | the Claude Code plugin | printer tools + the 3d-printer skill + `/printer-status`, `/printer-setup` |
| Claude.ai or any Claude, no software | the `.skill` file | printing know-how only (can't reach the printer) |

> Claude Desktop does not reliably pass desktop extensions into Code sessions, so if you use both, install both.

### Claude Desktop (chat) - one click

1. Download `printer-bridge.mcpb` from the [latest release](https://github.com/dreamsandschemes/claude-printer-bridge/releases/latest) and double-click it (or Claude Desktop > Settings > Extensions > Advanced settings > Install Extension...).
2. Fill in: printer type (or model, e.g. `K1C`), printer IP, and the API key / password / access code if your printer needs one (stored in your OS keychain). Choose the folder(s) Claude may upload G-code from. Already have a [printers file](#one-printers-file-for-every-claude-app)? You can leave these empty.
3. Switch the extension **on** (Settings > Extensions > 3D Printer Bridge).
4. In a new chat: "Use detect_printer on 192.168.1.50" if you're unsure of the type, then "how's my printer?".

Claude Desktop ships its own Node.js; nothing else to install.

**macOS:** if Claude says the printer is unreachable but it's on, allow Claude under System Settings > Privacy & Security > Local Network, then quit and reopen Claude.

### Claude Code - plugin

**Claude Code in the terminal:** type

```bash
/plugin marketplace add dreamsandschemes/claude-printer-bridge
```

```bash
/plugin install printer-bridge@printer-bridge
```

**Claude Desktop's Code tab:** `/plugin` there opens the app's own plugin page instead, so add these two entries to `~/.claude/settings.json` (Windows: `%USERPROFILE%\.claude\settings.json`; create the file if it doesn't exist, and merge with anything already in it):

```json
{
  "extraKnownMarketplaces": {
    "printer-bridge": { "source": { "source": "github", "repo": "dreamsandschemes/claude-printer-bridge" } }
  },
  "enabledPlugins": { "printer-bridge@printer-bridge": true }
}
```

Start a new Code session and approve the plugin if asked; Claude Code downloads it from GitHub. This works for terminal Claude Code too.

Then set up your printer in the [printers file](#one-printers-file-for-every-claude-app) (or run `/printer-setup` and Claude walks you through it), and start a new session. Requires Node.js 18.17 or newer.

Environment variables also work, and override the file for a single printer: `PB_PRINTER_TYPE`, `PB_PRINTER_HOST`, `PB_PRINTER_API_KEY`, `PB_PRINTER_SERIAL`, `PB_PRINTER_PORT`, `PB_PRINTER_NAME`, `PB_CAMERA_URL`, `PB_UPLOAD_DIRS` (`:`-separated, `;` on Windows), `PB_CONFIG_FILE` (another file path), `PB_MAX_HOTEND_TEMP`, `PB_MAX_BED_TEMP`, `PB_READ_ONLY`.

### Skill only (no install, any Claude)

Download `3d-printer.skill` from the [latest release](https://github.com/dreamsandschemes/claude-printer-bridge/releases/latest) and add it under Settings > Capabilities > Skills. It adds the printing know-how (diagnosis, materials, setup help) to Claude.ai or Claude Desktop without any software. With a shell (Claude Code) it can also drive Moonraker/OctoPrint/PrusaLink/Duet with `curl`. Without the extension it can't reach your printer from chat.

## One printers file for every Claude app

Every copy of the plugin automatically reads `~/.claude-printer-bridge/printers.json` (on Windows `%USERPROFILE%\.claude-printer-bridge\printers.json`). Set your printers up there once and Claude Desktop chat and Claude Code both use them.

```json
{
  "default_printer": "k1c",
  "printers": [
    { "name": "k1c", "type": "creality", "host": "192.168.1.50" },
    { "name": "voron", "type": "moonraker", "host": "voron.local" },
    { "name": "p1s", "type": "bambu", "host": "192.168.1.70", "serial": "01P00A000000000", "api_key_env": "BAMBU_CODE" }
  ],
  "upload_dirs": ["~/Downloads"],
  "limits": { "max_hotend_temp": 300, "max_bed_temp": 100 }
}
```

- `type` accepts model and software names too (`K1C`, `MK4`, `P1S`, `Klipper`, `OctoPi`...).
- Keep it private: `chmod 600 ~/.claude-printer-bridge/printers.json`. Prefer `api_key_env` (reads the secret from an environment variable) over writing `api_key` in the file.
- A printer set up both here and in the Desktop extension settings appears once.
- **Safety limits combine strictly:** when both the file and the app settings set a limit, the lower one wins, so neither can loosen the other.
- `read_only`, `expert_gcode` and `allow_remote_hosts` can also be set here (`true`).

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

## Listed on HOL Plugins

[3D Printer Bridge on HOL Plugins](https://hol.org/registry/plugins/dreamsandschemes%2Fclaude-printer-bridge?utm_source=hol_marketplace&utm_medium=plugins_badge&utm_campaign=listed_link&utm_content=dreamsandschemes%2Fclaude-printer-bridge) shows the latest scan, trust score and release evidence for this plugin.

## Contributing

Printer reports and new printer types are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately (see [SECURITY.md](SECURITY.md)).

## License

MIT. Not affiliated with Anthropic, Creality, Prusa, Bambu Lab, Duet3D, OctoPrint or Klipper.
