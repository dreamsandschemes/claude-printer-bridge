# Filament quick reference

Starting points; the spool label wins when it differs. Hardened/high-temp materials need an all-metal hotend and often a hardened nozzle.

| Material | Nozzle °C | Bed °C | Part fan | Enclosure | Notes |
|---|---|---|---|---|---|
| PLA | 200-220 | 55-60 | 100 % | open door/lid | easiest; soft above ~55 °C |
| PLA+ / Silk PLA | 210-230 | 55-65 | 100 % | open | silk: slower, hotter |
| PETG | 230-250 | 70-85 | 30-50 % | optional | stringy; use glue stick as release on smooth PEI |
| TPU 95A | 220-235 | 40-60 | 50-100 % | open | slow (20-40 mm/s), minimal retraction, direct drive preferred |
| ABS | 240-260 | 95-110 | 0-20 % | closed | fumes - ventilate; warps without enclosure |
| ASA | 245-265 | 95-110 | 0-30 % | closed | UV resistant; fumes - ventilate |
| PC | 260-300 | 100-120 | 0-20 % | closed | very hot; check printer limits |
| Nylon (PA) | 245-280 | 70-90 | 0-30 % | closed | must be dried; glue stick |
| PLA-CF / PETG-CF | +10 °C over base | as base | as base | as base | **hardened nozzle** - abrasive |
| PA-CF / PA-GF | 270-300 | 80-100 | 0-20 % | closed | hardened nozzle, dry thoroughly |

Preheat for filament change: PLA 220, PETG 240, ABS/ASA 250, TPU 230 (bed can stay off).

Drying: PLA 45-50 °C, PETG 60-65 °C, ABS/ASA 70-80 °C, TPU 50-55 °C, Nylon 70-80 °C; 4-8 hours. Wet filament: popping/hissing, stringing, rough surface.

K1/K1C note: max hotend 300 °C; the K1C ships with a hardened steel nozzle, so CF-filled filaments are fine on it.
