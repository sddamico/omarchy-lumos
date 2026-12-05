# Glossary

- **Lux**: ambient light from the sensor, smoothed over a few seconds
- **Curve**: where a lux level sits between dark (0) and full brightness (1), on a log scale
- **Daylight**: 1 between sunrise and sunset, 0 at full night, linear over the fades. Without coordinates, sunrise and sunset are 07:00 and 21:00 by the clock
- **Solar day**: the day as the sun keeps it at the location's longitude, used for sunrise and sunset instead of the local calendar day
- **Floor**: the brightness in the dark, from `minBrightness` by day to `nightMinBrightness` at full night by daylight
- **Night factor**: the setting that scales the curve above the floor at full night
- **Night scale**: the multiplier in effect now, between the night factor and 1 by daylight
- **Offsets**: the person's learned preference, one for the day and one for the night, added to the curve above the floor. Set whenever the backlight changes by something other than Lumos while the panel is on. A change lands mostly on the offset for the period it is made in
- **Offset**: the day and night offsets blended by daylight
- **Target**: `floor + ((1 − floor) × curve + offset) × night scale`, clamped to 1%–100%
- **Ramp**: the one-second step from the current backlight to the target, when a change in light is visible
- **Settled lux**: the light level Lumos last acted on. Fades and settings changes move the backlight at this level in single steps, so sensor noise changes nothing
- **Light change**: lux at least 2 lux from the settled lux, or ten readings in a row on the same side of it (drift). Only a light change that is also worth a ramp moves the settled lux
