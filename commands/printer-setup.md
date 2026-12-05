---
description: Connect Claude to a 3D printer on your network (detects the type for you)
argument-hint: "[printer IP address]"
---
Use the 3d-printer skill and its references/setup.md. Help me connect my 3D printer. If I gave an IP ($ARGUMENTS), run detect_printer on it; otherwise call list_printers and help me find the IP first. Then tell me exactly which printer type, port and credential to enter in the extension settings (or which PB_* environment variables to set for Claude Code), and how to find that credential on my printer. Never ask me to paste passwords or keys into the chat.
