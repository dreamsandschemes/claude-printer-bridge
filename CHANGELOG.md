# Changelog

## Unreleased
- 3d-printer skill: go straight to `get_status` for printer questions, and in Claude Code load the 3D Printer Bridge tools (ToolSearch) before using the shell. Install the skill for Claude Code by copying `skills/3d-printer` to `~/.claude/skills/`.

## 1.0.4
- Tool descriptions and server instructions tell Claude to use get_status directly for printer questions, instead of running network checks or other tools first. Descriptions now mention "3D printer" so Claude's tool search finds them.

## 1.0.3
- Retries a connection once when the printer is briefly unreachable (seen right after the extension restarts on macOS). Commands that change the printer are never retried.
- Connection errors from Creality (WebSocket) and Bambu (MQTT) printers now give the same plain-English hints as other printers, including the macOS Local Network fix.

## 1.0.2
- Printer list shows auto-detected cameras instead of "no camera".
- "Host unreachable" errors on macOS explain the Local Network privacy setting.
- Bundle built without directory entries so the official `mcpb unpack` tool can read it.

## 1.0.1
- Printer type accepts model and software names (K1C, MK4, P1S, Klipper, OctoPi...).
- Server finishes in-flight requests before exiting.

## 1.0.0
- First release: Klipper/Moonraker, OctoPrint, PrusaLink, Duet/RRF, Bambu Lab LAN and Creality stock firmware.
- Safety layer: local-network only, confirmations, temperature caps, blocked G-code, upload folder allowlist and file scanning, audit log, secret redaction.
- Verified on a Creality K1C (firmware 1.3.3.46).
