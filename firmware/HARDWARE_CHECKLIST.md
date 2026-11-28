# Beacon hardware checklist

Manual run by the owner on the dev stack when firmware changes. Specs: `.kiro/specs/beacon-firmware/`, `.kiro/specs/beacon-rgb-buzzer/`.
Setup: flashed Beacon with your local secrets header, serial monitor open, a stopwatch, a way to trigger an incident (drill or fake event) and to resolve it.
Record the outcome of each step in the result lines, then paste them into the handbook experiment log.

Checks marked **buzzer builds only** apply only to a build with the buzzer option (`esp32_rgb`, `esp32_rgb_example`). Skip them otherwise. The light checks stand alone.

> **Warning:** wire the buzzer as a 3-pin buzzer module, or drive a bare buzzer through an NPN transistor. Never connect a bare buzzer straight to the GPIO pin.

## Steps

| # | Do | Pass when | Req |
| --- | --- | --- | --- |
| 0 | RGB build only: flash the RGB env and power on. Check polarity, then the buzzer type (buzzer builds only) | Offline shows blue. Inverted colours (red shows cyan, and so on) mean the LED is common anode: set the common-anode flag. Buzzer builds only: a buzzer that sounds at boot is active-low: set the active-low flag. A buzzer that only clicks is passive: set the passive type | 1.4, 1.6, 2.7, 2.8 |
| 1 | Power on with Wi-Fi available, no incident open. Buzzer builds only: also listen from power-on | The light shows the blue Offline pattern, then dim white blink (No_Signal) or steady green once the retained message is applied. Buzzer builds only: silent at boot and while Offline before the first connection | 5.3, 1.6, 3.4 |
| 2 | Trigger the alarm; start the stopwatch. Buzzer builds only: listen, then ack at level 2 within 30 s | The light shows red blink (level 2) within 60 s. Buzzer builds only: about 1 beep/s, each beep with the red flash. After the ack the beeps keep running until about 30 s, then stop | 3.3, 2.3, 2.9 |
| 3 | Let the first ack timeout pass with no ack. Buzzer builds only: listen for 60 s or more | The light shows fast red blink, at most 3 flashes per second. Buzzer builds only: about 3 beeps/s, stopping after about 60 s while the light keeps flashing | 3.4, 2.4, 2.5 |
| 4 | Power-cycle the Beacon while at level 2 | The light shows Offline at boot, then red blink again after connect. Buzzer builds only: silent at boot, then beeps again after the power cycle at level 2 | 5.8, 3.3 |
| 5 | Resolve the incident (alarm to OK) | The light shows steady green. Buzzer builds only: silent at level 0 | 3.1, 2.2 |
| 6 | Power-cycle the Beacon at level 0 | The light shows Offline at boot, then steady green (not dim white) | 5.8 |
| 7 | Open an incident again, then switch the Wi-Fi access point off | The light shows the blue Offline pattern within about 45 s. Buzzer builds only: silent while Offline | 5.5, 2.2 |
| 8 | Switch Wi-Fi back on. Buzzer builds only: if the return happens during level 3, listen | Offline clears and the current level shows on the light without a restart. Buzzer builds only: beeps again for up to that level's limit (expected, per the known limitation of the spec) | 5.6, 3.2 |
| 9 | Watch the light during every reconnect attempt in steps 7 and 8 | The animation never freezes, even during the 1 to 3 s TLS connect | 3.6 |

## Result lines

Copy, fill in, and paste into the experiment log. Use `pass` or `fail`, plus the measured value where shown.
Lines marked "buzzer builds only" are left out for builds without the buzzer.

```text
beacon-hw | date: ____ | firmware commit: ____ | board: ____ | driver: strip / rgb (common cathode / common anode) | buzzer: none / active / passive (active-high / active-low)
0 RGB polarity and buzzer type set (RGB build only): ____
1 boot Offline then level/No_Signal: ____
1b buzzer silent at boot and Offline before first connection (buzzer builds only): ____
2 alarm -> red: ____ s (limit 60)
2b buzzer ~1 beep/s with red flash at level 2; after ack beeps run until ~30 s: ____ s (buzzer builds only)
3 level 3 fast red, flashes/s: ____
3b buzzer ~3 beeps/s at level 3, stops after ~60 s, light keeps flashing: ____ s (buzzer builds only)
4 power cycle at level 2 -> red: ____
4b buzzer beeps again after power cycle at level 2: ____ (buzzer builds only)
5 close -> green: ____
5b buzzer silent at level 0: ____ (buzzer builds only)
6 power cycle at level 0 -> green: ____
7 Wi-Fi off -> Offline after: ____ s (expect <= ~45)
7b buzzer silent while Offline: ____ (buzzer builds only)
8 Wi-Fi on -> level restored after: ____ s
8b buzzer beeps again for up to the limit when Wi-Fi returns during level 3 (expected, known limitation): ____ s (buzzer builds only)
9 light freeze during reconnect: none / seen at ____
notes: ____
```

Do not paste Wi-Fi names, passwords, endpoints, certificates or phone numbers into the log.
