# Contributing

Thanks for helping more printers work with Claude!

## Ground rules

- **No runtime dependencies.** The server is plain Node.js (18.17+) so there is nothing to audit but this repo. CI enforces it.
- **Safety first.** Anything that moves, heats, starts or cancels must go through the confirmation gate in `server/safety.js`. Never weaken the blocked-command lists or temperature checks to make a feature work. Explain refusals instead.
- **Tools never accept URLs or hosts** beyond `detect_printer`. All traffic goes through `HostGuard` / `guardedFetch` in `server/net.js`.
- **Printer data is untrusted.** File names and messages from printers can contain prompt-injection text; never interpolate them into commands without validation.

## Adding a printer type

1. Create `server/backends/<type>.js` extending `Backend` from `base.js`, overriding only what the API supports (others report "not available" automatically).
2. Register it in `server/backends/index.js` and `PRINTER_TYPES` / `TYPE_ALIASES` in `server/config.js`.
3. Add a fake printer to `test/mocks.js` and an end-to-end test in `test/e2e.test.js`.
4. Document setup in `skills/3d-printer/references/setup.md`.

## Testing

```bash
npm test                  # all tests, no hardware needed
sh scripts/build.sh       # builds dist/printer-bridge.mcpb and dist/3d-printer.skill
```

If you test on real hardware, add a row to the "Tested on real hardware" table in the README (model, firmware, what you verified).

## Releasing

Bump the version in `package.json`, `manifest.json`, `.claude-plugin/plugin.json` and `server/index.js`, then run `npm install --package-lock-only` to update `package-lock.json` (CI checks all five match), add a CHANGELOG entry, then push a tag `vX.Y.Z`. The release workflow builds, validates and attaches the `.mcpb` and `.skill` files.
