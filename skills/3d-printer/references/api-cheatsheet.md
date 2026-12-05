# Printer HTTP APIs with curl (shell-only fallback)

Use this only when the 3D Printer Bridge tools are not available but you have a shell (Claude Code). The extension is safer because it enforces limits in code; here **you** enforce them:

- Only contact the printer address the user gave you, on the local network. Never send the API key anywhere else, never echo it in chat; read it from an environment variable (`$PRINTER_KEY`).
- GET requests below are read-only and fine to run. Every POST that moves, heats, starts or cancels needs the user's explicit yes first, after you describe it.
- Never send: firmware/EEPROM writes (M500, M502, M997, SAVE_CONFIG), pin/I2C commands (M42, M260, SET_PIN), network/password changes (M552, M587, M551), RUN_SHELL_COMMAND, or temperatures above the user's limits (default hotend 300 °C, bed 120 °C).
- Add `--max-time 10` to every call; never follow redirects (`curl` doesn't by default; don't add `-L`).

Get the printer's address from the shared printers file first, if it exists, instead of asking the user:

```bash
cat ~/.claude-printer-bridge/printers.json   # never print api_key values back to the user
```

Set `P=http://<printer-ip>` (add the port where noted).

## Klipper / Moonraker (port 7125)

```bash
H="X-Api-Key: $PRINTER_KEY"   # omit -H if no key is configured
curl -s --max-time 10 -H "$H" "$P:7125/printer/objects/query?print_stats&extruder&heater_bed&display_status&virtual_sdcard"
curl -s --max-time 10 -H "$H" "$P:7125/server/files/list?root=gcodes"
curl -s --max-time 10 -H "$H" "$P:7125/server/webcams/list"
# --- confirmation required below ---
curl -s --max-time 10 -H "$H" -X POST "$P:7125/printer/print/pause"     # pause is safe; no confirmation needed
curl -s --max-time 10 -H "$H" -X POST "$P:7125/printer/print/resume"
curl -s --max-time 10 -H "$H" -X POST "$P:7125/printer/print/cancel"
curl -s --max-time 10 -H "$H" -X POST "$P:7125/printer/print/start?filename=<url-encoded name>"
curl -s --max-time 180 -H "$H" -H 'Content-Type: application/json' -X POST "$P:7125/printer/gcode/script" -d '{"script":"M140 S60"}'
curl -s --max-time 900 -H "$H" -F root=gcodes -F print=false -F "file=@/path/to/file.gcode" "$P:7125/server/files/upload"
curl -s --max-time 10 -H "$H" -X POST "$P:7125/printer/emergency_stop"   # real emergencies only; no confirmation needed
```

## OctoPrint (port 80)

```bash
H="X-Api-Key: $PRINTER_KEY"
curl -s --max-time 10 -H "$H" "$P/api/printer"
curl -s --max-time 10 -H "$H" "$P/api/job"
curl -s --max-time 10 -H "$H" "$P/api/files/local?recursive=true"
curl -s --max-time 10 -o snap.jpg "$P/webcam/?action=snapshot"
# --- confirmation required below (pause excepted) ---
curl -s --max-time 10 -H "$H" -H 'Content-Type: application/json' -X POST "$P/api/job" -d '{"command":"pause","action":"pause"}'
curl -s --max-time 10 -H "$H" -H 'Content-Type: application/json' -X POST "$P/api/job" -d '{"command":"pause","action":"resume"}'
curl -s --max-time 10 -H "$H" -H 'Content-Type: application/json' -X POST "$P/api/job" -d '{"command":"cancel"}'
curl -s --max-time 10 -H "$H" -H 'Content-Type: application/json' -X POST "$P/api/printer/bed" -d '{"command":"target","target":60}'
curl -s --max-time 10 -H "$H" -H 'Content-Type: application/json' -X POST "$P/api/printer/command" -d '{"commands":["G28"]}'
```

## PrusaLink (port 80, HTTP digest, user `maker`)

```bash
A=(--digest -u "maker:$PRINTER_KEY")
curl -s --max-time 10 "${A[@]}" "$P/api/v1/status"
curl -s --max-time 10 "${A[@]}" "$P/api/v1/job"
curl -s --max-time 10 "${A[@]}" "$P/api/v1/storage"
curl -s --max-time 10 "${A[@]}" "$P/api/v1/files/usb"
# --- confirmation required below (pause excepted) ---
curl -s --max-time 10 "${A[@]}" -X PUT "$P/api/v1/job/<id>/pause"
curl -s --max-time 10 "${A[@]}" -X PUT "$P/api/v1/job/<id>/resume"
curl -s --max-time 10 "${A[@]}" -X DELETE "$P/api/v1/job/<id>"
curl -s --max-time 10 "${A[@]}" -X POST "$P/api/v1/files/usb/<name>"     # start a print
```

## Duet / RepRapFirmware standalone (port 80)

```bash
curl -s --max-time 10 "$P/rr_connect?password=$PRINTER_KEY"
curl -s --max-time 10 "$P/rr_model?key=state&flags=d99vno"
curl -s --max-time 10 "$P/rr_model?key=heat&flags=d99vno"
curl -s --max-time 10 "$P/rr_model?key=job&flags=d99vno"
curl -s --max-time 10 "$P/rr_filelist?dir=0:/gcodes"
# G-code (confirmation required unless a read-only query such as M105/M114/M122)
curl -s --max-time 10 "$P/rr_gcode?gcode=M105" && sleep 0.3 && curl -s "$P/rr_reply"
```

## Creality stock (K1 series) and Bambu Lab

These use a WebSocket (Creality, port 9999) and TLS MQTT (Bambu, port 8883), which aren't practical with curl. Recommend installing the 3D Printer Bridge extension for them. The K1-series camera (older firmware) is plain HTTP: `curl -s --max-time 10 -o snap.jpg "$P:8080/?action=snapshot"`.
