# Changelog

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
