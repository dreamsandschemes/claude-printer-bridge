---
description: Check on your 3D printer - status, temperatures, progress and a camera look
argument-hint: "[printer name]"
---
Use the 3d-printer skill. Check the printer $ARGUMENTS (or the default printer): call get_status, and if it is printing or paused, also get_camera_snapshot (turn the light on first if it is dark). Report in 3-5 lines: state, progress and finish time, temperatures vs targets, layer, and anything that looks wrong in the picture. Do not take any action on the printer unless I ask.
