# Lumos

An [Omarchy](https://omarchy.org) shell plugin that sets the laptop backlight from the ambient light sensor. It dims further after sunset, at the location you have set for Omarchy's weather, and learns from the brightness keys.

## Install

```bash
omarchy plugin add https://github.com/sddamico/omarchy-lumos --enable
```

Lumos needs an ambient light sensor exposed through the kernel's IIO subsystem (`in_illuminance_raw`), such as the one in the Framework Laptop 13. Without one it stays idle.

Night follows the sun at the same location as the weather panel, which needs coordinates:

```bash
omarchy weather location --set "New York" 40.7128,-74.0060
```

Without coordinates (a location with only a name, or left on IP auto-detect) night follows the clock instead: the evening fade starts at 21:00 and the morning fade ends at 07:00.

It uses `brightnessctl`, `jq` and `omarchy-hw-display`, all of which ship with Omarchy. It makes no network requests. It keeps your learned offsets in `~/.local/state/lumos.json`.

## Remove

```bash
omarchy plugin remove sddamico.lumos
```

The backlight stays where it was.

## How it behaves

- Reads the sensor every second and smooths it, so a hand passing over the sensor changes nothing and a lamp switched on settles within a few seconds
- Stops reading while the panel is off: lid closed, locked, idle or suspended
- Maps light to brightness on a log curve, from `minBrightness` in the dark to 100% at 1000 lux
- Over the hour after sunset the dark end of the curve drops to `nightMinBrightness` and everything above it scales down by `nightFactor`. Both return over the hour before sunrise. The backlight follows the fade continuously, in steps too small to see
- Follows a change in light only when it would be visible, which takes a smaller step in a dim room than a bright one, and ramps there over about a second. A brightness key pressed mid-ramp stops it
- Pressing the brightness keys sets your offset: the curve shifts so its target matches what you chose, and keeps adapting from there. Day and night keep separate offsets, so a choice made at night doesn't carry into the day. Offsets survive restarts

## Settings

Optional keys on the plugin's entry in `~/.config/omarchy/shell.json`. Changes apply on save; a save that isn't valid JSON is ignored.

```json
"plugins": [
  { "id": "sddamico.lumos", "nightFactor": 0.6, "minBrightness": 3 }
]
```

| Key | Default | Meaning |
|---|---|---|
| `minBrightness` | `5` | Percent at 0 lux by day, from 1 to 100 |
| `nightMinBrightness` | `3` | Percent at 0 lux at full night, from 1 up to `minBrightness` |
| `nightFactor` | `0.7` | Multiplier on the curve above the floor at full night, from 0.1 to 1 |
| `fadeMinutes` | `60` | Length of each night fade, at least 1. Read the same way as Sundown's |

## Status

```bash
omarchy-shell lumos status   # devices, whether the screen is on, smoothed lux, daylight, offsets, target and settings
omarchy-shell lumos reset    # forget the learned offsets
```

## Development

The curve, night scaling and settings parsing are plain JavaScript in `Lumos.js`:

```bash
node --test test/
omarchy plugin validate .
```

## License

MIT
