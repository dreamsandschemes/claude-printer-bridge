# Changelog

## 1.0.9
Safety fixes for G-code checks. Updating is recommended, especially if you upload files you didn't slice yourself.
- Upload scan: every line now goes through the same checks as G-code sent live. Before, lines starting with a move or most other commands were skipped, so a forbidden command or over-limit temperature later on the line (`G1 X10 M997`) was missed.
- Upload scan: lines are checked in full. Before, only the first 250 characters were. Long lines are not refused for their length alone up to 16,384 characters, because slicers write long `EXCLUDE_OBJECT_DEFINE` lines.
- Upload scan and live sends: commands written without spaces (`M104S500`), with extra spaces (`M 104 S500`), with a sub-number (`M104.0`), with repeated or quoted values, or after a line number are now recognised, so the temperature caps and blocked commands apply to them. Before, these needed your confirmation when sent live but were not refused.
- Temperatures given as an expression (`M104 S{...}`) are refused, because they can't be checked against your limit.

## 1.0.8
- Listed on HOL Plugins: README badge and listing link.
- Each release is now scanned by HOL Guard, attested on GitHub and recorded on the HOL listing (`.github/workflows/hol-plugin-release.yml`, called from the release workflow).
- CI supply chain: GitHub Actions pinned to commit SHAs, Dependabot for actions and npm, `package-lock.json` (still zero dependencies).
- README: demo GIF and real-footage GIF of a K1C mid-print.
- No changes to the plugin's behaviour.

## 1.0.7
- Claude Code install for Claude Desktop's Code tab (where `/plugin` opens the app's plugin page): add the marketplace and plugin to `~/.claude/settings.json`. Documented in the README, setup guide and skill.
- Skill recognises the plugin's tool names in Claude Code (`mcp__plugin_printer-bridge_printer-bridge__*`).
- 3d-printer skill: when the printer tools are missing in Claude Code, read the printer's address from the shared printers file instead of asking for it, and tell the user the exact two `/plugin` commands.

## 1.0.6
- One printers file for every Claude app: `~/.claude-printer-bridge/printers.json` is read automatically by the Claude Desktop extension and the Claude Code plugin, so printers are set up once. The file can also hold `upload_dirs`.
- Safety limits from the file and the app settings combine by taking the stricter value.
- The same printer in both the file and the Desktop settings is listed once.
- Claude Code plugin no longer sets hard-coded defaults that would override the file.
- `/printer-setup` saves the printer to the shared file. README explains which install each Claude app needs (Claude Desktop does not reliably pass desktop extensions into Code sessions).

## 1.0.5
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
