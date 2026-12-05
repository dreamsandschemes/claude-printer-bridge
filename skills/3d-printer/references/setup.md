# Connecting a printer

## Contents
1. Find the printer's IP address
2. Which type to choose
3. Per-brand details
4. Installing the extension (Claude Desktop) / plugin (Claude Code)
5. Several printers

## 1. Find the IP address

Any of: the printer screen (Settings > Network), your router's device list, the slicer's device tab (OrcaSlicer, Creality Print, Bambu Studio, PrusaSlicer), or for Klipper machines the Mainsail/Fluidd URL you already use. Give the printer a fixed (reserved) IP in the router so it doesn't change.

With the extension installed, `detect_printer` with the IP tells you which API answers and the port.

## 2. Which type

| Printer / setup | Type | Port | Credential |
|---|---|---|---|
| Klipper with Mainsail/Fluidd (Voron, RatRig, Sovol SV06+/SV07/SV08, Elegoo Neptune 4, Qidi, Sonic Pad, **rooted** Creality K1/K1C/K1 Max, Ender 3 V3 with root) | `moonraker` | 7125 (sometimes 80, 4408 or 7130) | usually none; API key only if Moonraker auth is enabled |
| Any USB printer connected to OctoPrint/OctoPi (Ender 3, CR-10, Prusa MK3, Anycubic i3, Artillery...) | `octoprint` | 80 | API key (OctoPrint > Settings > Application Keys) |
| Prusa MK4/MK4S, MK3.9, XL, MINI, Core One | `prusalink` | 80 | PrusaLink password (printer: Settings > Network > PrusaLink); username `maker` |
| Duet 2/3 / RepRapFirmware | `duet` | 80 | board password if set with M551, else empty |
| Bambu Lab X1, P1, A1, H2D | `bambu` | 8883 | LAN access code + serial number (printer: Settings > Network & Device) |
| **Stock** Creality K1, K1C, K1 Max, K1 SE, K2 | `creality` | 9999 | none |
| Plain Marlin printer on USB with nothing else | - | - | Put OctoPrint on a Raspberry Pi (or Klipper), then use that type. Direct USB is deliberately not supported: opening the serial port resets most boards, which would kill a running print. |

## 3. Per-brand details

**Creality K1 / K1C / K1 Max (stock firmware).** Use type `creality`. Works: status, temperatures, pause/resume/cancel, light, fans and homing via G-code, file list, starting files already on the printer (experimental), camera on older firmware (MJPEG on port 8080). Not possible over the stock socket: uploading files (send them from Creality Print or OrcaSlicer's device tab), and camera on firmware 1.3.5.22+ (WebRTC only).
Camera tip: the K1C camera sits low at the front, so the print head can block the view when parked; turn the light on (`set_light`) before a snapshot. Verified on firmware 1.3.3.46: status, file list and camera snapshot.
If the touchscreen is broken: everything above still works over the network as long as the printer was already on Wi-Fi or Ethernet. The K1C has an Ethernet port, which avoids needing the screen for Wi-Fi setup.
**Rooted** K1-series (Creality's official root option + Helper Script with Moonraker and Fluidd/Mainsail): use type `moonraker`, port 7125, for full features (uploads, G-code replies, webcam list).

**Bambu Lab.** Enable LAN Only Mode on the printer to see the access code. Newer firmware (2025+) only accepts control commands from third-party tools when *Developer Mode* is enabled too; status reading usually works without it. Files can't be uploaded or started from here; send from Bambu Studio / OrcaSlicer, then Claude can monitor, pause and stop. The first connection remembers the printer's certificate; if it later changes (new printer, firmware reset), the extension refuses until you remove the old entry from `~/.claude-printer-bridge/known_printers.json`.

**PrusaLink.** No raw G-code or temperature control exists in PrusaLink by design. Status, files, uploads, start/pause/resume/stop work. Prusa Connect (cloud) is not used.

**OctoPrint.** Create an application key for "Claude" under Settings > Application Keys rather than using the global key, so you can revoke it separately. The camera snapshot comes from OctoPrint's webcam settings.

**Moonraker.** If Moonraker has `[authorization]` with trusted clients, add your computer's IP range to `trusted_clients` or create an API key (Mainsail: Settings > Interface > API key). Klipper macros you defined (PRINT_START, LOAD_FILAMENT, BED_MESH_CALIBRATE...) can be called with `send_gcode` (they need confirmation).

## 4. Installing

Each Claude app needs its own install; all of them read the same printers file (section 5), so the printer is set up once.

- **Claude Desktop chat:** double-click `printer-bridge.mcpb` from the GitHub release, fill in the settings (or leave them empty if the printers file exists), and switch the extension on. Claude Desktop includes Node.js.
- **Claude Code in the terminal:** `/plugin marketplace add dreamsandschemes/claude-printer-bridge`, then `/plugin install printer-bridge@printer-bridge`, then start a new session.
- **Claude Desktop's Code tab:** `/plugin` opens the app's plugin page there instead. Add these entries to `~/.claude/settings.json` (merge with what's already in it; back it up first), then start a new Code session and approve the plugin if asked:

```json
{
  "extraKnownMarketplaces": {
    "printer-bridge": { "source": { "source": "github", "repo": "dreamsandschemes/claude-printer-bridge" } }
  },
  "enabledPlugins": { "printer-bridge@printer-bridge": true }
}
```
 Requires Node.js 18.17+. Claude Desktop does not reliably pass its desktop extensions into Code sessions, so Code users need the plugin even if the Desktop extension is installed.

**macOS "host unreachable" while the printer is online:** macOS 15+ asks each app for Local Network access. If Claude was denied (or never asked), every connection fails with "no route to host". Fix: System Settings > Privacy & Security > Local Network > turn on Claude, then quit (Cmd+Q) and reopen Claude.

## 5. The printers file (shared by every Claude app)

Path: `~/.claude-printer-bridge/printers.json` (Windows: `%USERPROFILE%\.claude-printer-bridge\printers.json`). Every copy of the plugin reads it automatically. In Claude Code you can create it for the user: write the file, then `chmod 600` it. Never put the user's secrets in chat; use `api_key_env` or let the user paste the key into the file themselves.

```json
{
  "default_printer": "k1c",
  "printers": [
    { "name": "k1c", "type": "creality", "host": "192.168.1.50" },
    { "name": "voron", "type": "moonraker", "host": "voron.local", "port": 7125 },
    { "name": "mk4", "type": "prusalink", "host": "192.168.1.61", "api_key_env": "PRUSALINK_PASSWORD" },
    { "name": "p1s", "type": "bambu", "host": "192.168.1.70", "serial": "01P00A000000000", "api_key_env": "BAMBU_ACCESS_CODE" }
  ],
  "upload_dirs": ["~/Downloads"],
  "limits": { "max_hotend_temp": 300, "max_bed_temp": 110 }
}
```

`type` also accepts model/software names (K1C, MK4, P1S, Klipper, OctoPi). When both the file and the Desktop extension settings set a safety limit, the lower one wins. The same printer configured in both places is listed once.
