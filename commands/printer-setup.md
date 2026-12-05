---
description: Connect Claude to a 3D printer on your network (detects the type for you)
argument-hint: "[printer IP address]"
---
Use the 3d-printer skill and its references/setup.md. Help me connect my 3D printer. If I gave an IP ($ARGUMENTS), run detect_printer on it; otherwise call list_printers and help me find the IP first. Then save the printer in the shared printers file ~/.claude-printer-bridge/printers.json (create the folder if needed, keep any printers already in it, and chmod 600 the file) so both Claude Code and the Claude Desktop extension use it. If the printer needs a password, API key or access code, don't ask me to paste it into the chat: tell me where to find it and have me put it in the file myself (or use api_key_env). Finally tell me to start a new session and ask how my printer is doing.
