#!/bin/sh
# Builds dist/printer-bridge.mcpb (Claude Desktop extension) and
# dist/3d-printer.skill (instructions-only skill). No network access needed.
set -eu
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist
node --test test/*.test.js >/dev/null
zip -qrXD dist/printer-bridge.mcpb manifest.json package.json README.md SECURITY.md LICENSE server
(cd skills && zip -qrXD ../dist/3d-printer.skill 3d-printer)
echo "Built:"; ls -l dist
