# Security model

A 3D printer is a heater and motors on your network. An AI assistant connected to it must not be able to burn, crash, or compromise it, even if it is tricked by a malicious file name, web page or G-code comment (prompt injection). These protections are enforced **in code**, not just in instructions to the model.

## What the extension can reach

- **Only the printers you configure.** No tool accepts a URL. Camera and webcam URLs the printer reports are only fetched if they point at the printer's own IP address.
- **Local network only.** Hosts must resolve to private, loopback, link-local or VPN (CGNAT/Tailscale) addresses. Cloud metadata addresses are always blocked. Public hosts need an explicit opt-in setting.
- **DNS rebinding resistant.** The hostname is resolved once, checked, and the request goes to that IP.
- **No redirects followed**, 10-second default timeouts, response size caps.
- **No cloud services, no telemetry, no shell commands, no third-party npm packages.** The whole server is under 3,000 lines of plain Node.js in `server/`.
- **Files:** reads only `.gcode/.gco/.g/.bgcode` files inside the folders you choose; symlinks are resolved first so they cannot escape those folders. Never writes your files (except its own audit log and pin store in `~/.claude-printer-bridge/`, both private to your user).

## What it will do on a printer

| Action | Policy |
|---|---|
| Status, camera, file list, read-only G-code queries (M105, M114, M503, QUERY_ENDSTOPS...) | allowed |
| Pause, cool down, emergency stop | allowed without confirmation, even in monitor-only mode (they reduce risk) |
| Start, resume, cancel, heat, move, home, extrude, macros, uploads that start printing | **require your confirmation** |
| Temperatures above your caps (default hotend 300 °C, bed 120 °C, chamber 65 °C) - in any command, including macro parameters like `PRINT_START EXTRUDER=...` and inside uploaded files | **refused** |
| EEPROM/config writes (M500, M502, SAVE_CONFIG), raw pins (M42, SET_PIN, M950), cold extrusion (M302), soft endstops off (M211 S0), motor currents, SET_KINEMATIC_POSITION, FORCE_MOVE | **refused** (an "expert" setting allows them, still with confirmation) |
| Shell on the printer (RUN_SHELL_COMMAND), firmware flashing (M997), network/Wi-Fi/password changes (M552-M554, M586-M589, M551), writing files via G-code (M28/M29), I2C (M260/M261) | **always refused** |
| Several commands hidden on one line (`G28 M500`), control characters, >100 lines per call | **refused** |

Uploaded G-code files are scanned before upload: every line, in full, goes through the same checks as G-code sent live. Two differences: expert-only commands produce a warning instead of a refusal, because slicers use some in start G-code, and lines may be up to 16,384 characters long. Binary `.bgcode` cannot be scanned and says so.

## How confirmation works

1. **If Claude Desktop supports MCP elicitation**, the extension itself asks you in a dialog; the model cannot answer it. If you decline or ignore it, nothing happens.
2. **Otherwise** the tool returns a single-use code bound to the exact action (printer + arguments), valid for 3 minutes. Claude is instructed to show you the action and only re-send with the code after your explicit yes.

Be aware of the limit of (2): the code proves the action wasn't changed, but a model that ignores its instructions could use the code without asking you. That's why the hard limits above exist regardless of confirmation, and why Claude Desktop's own per-tool permission prompt is a good extra layer: tools that act on the printer are marked as non-read-only, so leave "Always allow" off for `send_gcode`, `start_print`, `upload_file` and `resume_print` if you want to approve each call yourself.

## Credentials

- In Claude Desktop, secrets go in the extension settings and are stored in the OS keychain.
- Secrets are never included in tool output (they are redacted even from error messages) or in the audit log.
- Use a dedicated OctoPrint application key / Moonraker API key for Claude so it can be revoked independently.
- Some printer APIs are plain HTTP on your LAN (OctoPrint, Moonraker, Duet, PrusaLink): a key could be sniffed by someone already on your network. That's a property of the printers, not this extension; keep printers on a trusted network and never port-forward them to the internet.

## Brand-specific notes

- **Creality stock firmware (port 9999):** this socket has had published remote-code-execution bugs. The extension only sends a fixed set of message shapes built from validated numbers, only starts files that already exist on the printer with conservative names, and only forwards G-code consisting of plain G-code characters (no quotes, `$`, `;`, `|`, `&`, backticks). Keep Creality firmware updated and the printer off untrusted networks.
- **Bambu Lab:** the printer's TLS certificate is self-signed. The extension checks that the certificate's name matches your printer's serial number and pins its fingerprint on first connection (trust on first use); if it changes, it refuses to send your access code.

## Audit log

Every action, refusal and error is appended to `~/.claude-printer-bridge/audit.log` (JSON lines, rotated at 5 MB, no secrets).

## Reporting problems

Please report security issues privately using GitHub's **Security > Report a vulnerability** on this repository, not in a public issue.
