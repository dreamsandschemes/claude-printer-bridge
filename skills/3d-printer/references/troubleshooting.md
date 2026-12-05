# Diagnosing prints

## Contents
1. Reading a camera snapshot
2. Failure → likely cause → fix
3. Status values that need attention
4. Klipper / firmware errors

## 1. Reading a camera snapshot

Turn the light on first (`set_light`) if the image is dark. Describe what you actually see; say when the image is too blurry or the part is out of frame rather than guessing. Check in this order:

1. **Is there a part on the bed, attached?** A part that moved, tipped or is being dragged = detached → pause.
2. **Spaghetti / bird's nest** - loose loops of filament in the air or around the nozzle → pause (or cancel if the part is gone).
3. **Blob on the nozzle** - a lump of plastic encasing the hotend → pause, cool down, ask the user to inspect. Growing blobs can rip heater/thermistor wires → if large, emergency stop.
4. **Layer shift** - the top section offset sideways from the bottom → cancel; usually belts/collision.
5. **Warping / corners lifting** off the bed.
6. **Gaps / under-extrusion** - thin, missing, see-through walls; possible clog or empty spool.
7. Normal: clean layers, part matches what the user expects at that progress %.

Compare progress % with what you see: at 60 % the part should be roughly 60 % of its height (not exact - wide bases print slower).

## 2. Failure → cause → fix

| Symptom | Likely causes | Fixes to suggest |
|---|---|---|
| First layer not sticking | dirty bed (finger grease), Z offset too high, bed too cold, draft | wash plate with dish soap/water or IPA, lower Z offset in 0.02 mm steps, raise bed 5 °C, glue stick for PETG on PEI (as release agent) |
| First layer rough/scraped, nozzle digging | Z offset too low | raise Z offset 0.02 mm at a time |
| Spaghetti mid-print | part detached, support failure, collision with curled edge | better adhesion (brim), supports, slower first layers, check for warping |
| Stringing | wet filament, temperature too high, retraction too low | dry filament (PLA 45-50 °C 6 h, PETG 65 °C 6 h), drop 5-10 °C, increase retraction slightly |
| Warping / lifted corners | cooling too fast, bed too cool, drafts, ABS/ASA without enclosure | brim, enclosure closed, higher bed temp, less part fan for ABS/ASA |
| Layer shift | loose belt, head hit a curled part, too high accel/speed, stepper overheating | tighten belts, enable Z-hop, reduce speed/accel, check nothing blocks the gantry |
| Under-extrusion / clicking extruder | partial clog, temp too low for speed, tangled spool, worn extruder gears | raise temp 5-10 °C or slow down, cold pull, check spool unwinds freely |
| Blob on nozzle | part detached and filament piled up; poor first layer | cool down, heat to print temp and remove blob carefully with pliers (user does this), check heater/thermistor wires |
| Thermal runaway / heater error | loose thermistor, failing heater cartridge, fan blowing on nozzle | stop printing; user must inspect wiring; do not just reset and retry |
| Elephant's foot | first layer squished, bed too hot | raise Z offset slightly, lower bed temp, elephant-foot compensation in slicer |

## 3. Status values

- `error`, `shutdown`, thermal messages, `health_alerts` (Bambu HMS), `err` (Creality) → report the message verbatim and stop issuing commands until understood.
- Target temperature reached but actual far below for minutes → heater/thermistor problem.
- Actual temperature above target by >15 °C and climbing → **thermal runaway risk → emergency_stop**.
- Progress stuck at the same % across several checks while state is "printing" → may be paused by the firmware (filament runout) or stalled; take a snapshot.

## 4. Klipper / firmware errors

- "Klipper not ready / shutdown" → read the message; after fixing the cause, `FIRMWARE_RESTART`.
- "Move out of range" → print/slicer bed size mismatch, or not homed.
- "Must home axis first" → `G28` (confirmation).
- "MCU 'mcu' shutdown: Timer too close" → host overloaded; restart; reduce webcam resolution.
- "Heater extruder not heating at expected rate" → thermistor/heater wiring or fan duct; inspect before retrying.
- Creality K1 series error codes (`err.errcode` / `err.key`) → report the code and look it up on the Creality wiki (wiki.creality.com) before retrying; don't guess what a code means.
