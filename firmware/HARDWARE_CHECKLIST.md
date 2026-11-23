# Beacon hardware checklist

Manual run by the owner on the dev stack when firmware changes. Spec: `.kiro/specs/beacon-firmware/`.
Setup: flashed Beacon with your local secrets header, serial monitor open, a stopwatch, a way to trigger an incident (drill or fake event) and to resolve it.
Record the outcome of each step in the result lines, then paste them into the handbook experiment log.

## Steps

| # | Do | Pass when | Req |
| --- | --- | --- | --- |
| 1 | Power on with Wi-Fi available, no incident open | Blue Offline pattern, then dim white blink (No_Signal) or steady green once the retained message is applied | 5.3 |
| 2 | Trigger the alarm; start the stopwatch | Red blink (level 2) within 60 s | 3.3 |
| 3 | Let the first ack timeout pass with no ack | Fast red blink, at most 3 flashes per second | 3.4 |
| 4 | Power-cycle the Beacon while at level 2 | Offline at boot, then red blink again after connect | 5.8 |
| 5 | Resolve the incident (alarm to OK) | Steady green | 3.1 |
| 6 | Power-cycle the Beacon at level 0 | Offline at boot, then steady green (not dim white) | 5.8 |
| 7 | Open an incident again, then switch the Wi-Fi access point off | Blue Offline pattern within about 45 s | 5.5 |
| 8 | Switch Wi-Fi back on | Offline clears and the current level shows without a restart | 5.6 |
| 9 | Watch the strip during every reconnect attempt in steps 7 and 8 | The animation never freezes, even during the 1 to 3 s TLS connect | 3.6 |

## Result lines

Copy, fill in, and paste into the experiment log. Use `pass` or `fail`, plus the measured value where shown.

```text
beacon-hw | date: ____ | firmware commit: ____ | board: ____
1 boot Offline then level/No_Signal: ____
2 alarm -> red: ____ s (limit 60)
3 level 3 fast red, flashes/s: ____
4 power cycle at level 2 -> red: ____
5 close -> green: ____
6 power cycle at level 0 -> green: ____
7 Wi-Fi off -> Offline after: ____ s (expect <= ~45)
8 Wi-Fi on -> level restored after: ____ s
9 LED freeze during reconnect: none / seen at ____
notes: ____
```

Do not paste Wi-Fi names, passwords, endpoints, certificates or phone numbers into the log.
