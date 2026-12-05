var DEFAULT_MIN_BRIGHTNESS = 5
var DEFAULT_NIGHT_MIN_BRIGHTNESS = 3
var DEFAULT_NIGHT_FACTOR = 0.7
var DEFAULT_FADE_MINUTES = 60

// Night by the clock when there are no coordinates: fades start at these hours
var CLOCK_SUNRISE_HOUR = 7
var CLOCK_SUNSET_HOUR = 21

// Roughly a bright office or a room by a window; any brighter is full brightness
var FULL_BRIGHTNESS_LUX = 1000

// omarchy-brightness-display never goes below 1%, so neither does Lumos
var LOWEST_FRACTION = 0.01

// Smallest change worth a ramp, in perceived lightness (roughly the cube root
// of luminance): about 0.6 points at 3%, 4 points at 50% and 6 points at 100%
var RAMP_THRESHOLD = 0.02

// Share of each new reading in the smoothed lux. A median over the last few
// readings comes first, so a spike or dip of up to two readings, such as a
// hand passing or resting briefly over the sensor, never reaches it.
var LUX_SMOOTHING = 0.5
var MEDIAN_READINGS = 5

var SUN_ZENITH_DEGREES = 90.833
var MINUTE_MS = 60 * 1000
var DAY_MS = 24 * 60 * MINUTE_MS

function radians(degrees) {
  return degrees * Math.PI / 180
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value))
}

// Sunrise and sunset around the solar noon nearest `date` at this longitude,
// by the NOAA solar position equations. The day is the solar day rather than
// the local calendar day, because time zones can sit far from local solar time
// (Samoa, Kiribati, a TZ unset to UTC), and solar midnight is where the evening
// and morning fades meet when they overlap near the polar circles.
function sunTimes(date, latitude, longitude) {
  var solarDate = new Date(date.getTime() + longitude / 360 * DAY_MS)
  var year = solarDate.getUTCFullYear()
  var dayStartUtc = Date.UTC(year, solarDate.getUTCMonth(), solarDate.getUTCDate())
  var dayOfYear = Math.round((dayStartUtc - Date.UTC(year, 0, 1)) / DAY_MS) + 1
  var yearAngle = 2 * Math.PI / 365 * (dayOfYear - 1)

  var equationOfTimeMinutes = 229.18 * (
    0.000075
    + 0.001868 * Math.cos(yearAngle)
    - 0.032077 * Math.sin(yearAngle)
    - 0.014615 * Math.cos(2 * yearAngle)
    - 0.040849 * Math.sin(2 * yearAngle))
  var declination =
    0.006918
    - 0.399912 * Math.cos(yearAngle)
    + 0.070257 * Math.sin(yearAngle)
    - 0.006758 * Math.cos(2 * yearAngle)
    + 0.000907 * Math.sin(2 * yearAngle)
    - 0.002697 * Math.cos(3 * yearAngle)
    + 0.00148 * Math.sin(3 * yearAngle)

  var latitudeRadians = radians(latitude)
  var hourAngleCosine =
    Math.cos(radians(SUN_ZENITH_DEGREES)) / (Math.cos(latitudeRadians) * Math.cos(declination))
    - Math.tan(latitudeRadians) * Math.tan(declination)
  var hourAngleDegrees = Math.acos(clamp(hourAngleCosine, -1, 1)) * 180 / Math.PI

  var solarNoonMinutes = 720 - 4 * longitude - equationOfTimeMinutes
  return {
    alwaysUp: hourAngleCosine < -1,
    neverUp: hourAngleCosine > 1,
    sunrise: new Date(dayStartUtc + (solarNoonMinutes - 4 * hourAngleDegrees) * MINUTE_MS),
    sunset: new Date(dayStartUtc + (solarNoonMinutes + 4 * hourAngleDegrees) * MINUTE_MS)
  }
}

// 1 from sunrise to sunset, 0 at full night, linear over the fade before
// sunrise and after sunset.
function daylightBetween(now, sunrise, sunset, fadeMinutes) {
  if (now >= sunrise && now <= sunset) return 1
  var minutesFromDaylight = (now < sunrise ? sunrise - now : now - sunset) / MINUTE_MS
  return Math.max(0, 1 - minutesFromDaylight / fadeMinutes)
}

function daylightAt(now, latitude, longitude, fadeMinutes) {
  var sun = sunTimes(now, latitude, longitude)
  if (sun.neverUp) return 0
  if (sun.alwaysUp) return 1
  return daylightBetween(now, sun.sunrise, sun.sunset, fadeMinutes)
}

// Without coordinates (a name-only or IP-detected weather location), night
// follows the clock instead of the sun.
function daylightNow(now, location, settings) {
  if (location) return daylightAt(now, location.latitude, location.longitude, settings.fadeMinutes)
  // Yesterday, today and tomorrow, so a long fade carries over midnight
  var daylight = 0
  for (var offset = -1; offset <= 1; offset++) {
    var sunrise = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, CLOCK_SUNRISE_HOUR)
    var sunset = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, CLOCK_SUNSET_HOUR)
    daylight = Math.max(daylight, daylightBetween(now, sunrise, sunset, settings.fadeMinutes))
  }
  return daylight
}

// The brightness in the dark: minBrightness by day, nightMinBrightness at full night.
function floorAt(daylight, settings) {
  return (settings.nightMinBrightness + (settings.minBrightness - settings.nightMinBrightness) * daylight) / 100
}

function nightScaleAt(daylight, settings) {
  return settings.nightFactor + (1 - settings.nightFactor) * daylight
}

// Perceived brightness follows the log of luminance, so equal ratios of lux
// get equal steps of backlight. 0 in the dark, 1 at full brightness.
function curveAt(lux) {
  return Math.min(1, Math.log10(1 + Math.max(0, lux)) / Math.log10(1 + FULL_BRIGHTNESS_LUX))
}

// The night factor scales only what sits above the floor, so the dark end of
// the night curve is exactly nightMinBrightness.
// The person keeps one offset for the day and one for the night, blended
// across the fades like everything else, so a choice made at night does not
// carry into the next day.
function offsetAt(offsets, daylight) {
  return offsets.night + (offsets.day - offsets.night) * daylight
}

function targetFraction(lux, offsets, daylight, settings) {
  var floor = floorAt(daylight, settings)
  var aboveFloor = ((1 - floor) * curveAt(lux) + offsetAt(offsets, daylight)) * nightScaleAt(daylight, settings)
  return clamp(floor + aboveFloor, LOWEST_FRACTION, 1)
}

// The offsets that make the target equal what the person just chose, so the
// curve keeps adapting around their preference. The change lands on the day
// or night offset by how much it is day or night now, weighted so the blend
// comes out exact. Not clamped: at night the night scale shrinks the offset
// again, so reaching a bright choice needs more than 1.
function learnOffsets(offsets, chosenFraction, lux, daylight, settings) {
  var floor = floorAt(daylight, settings)
  var needed = (chosenFraction - floor) / nightScaleAt(daylight, settings) - (1 - floor) * curveAt(lux)
  var change = (needed - offsetAt(offsets, daylight)) / ((1 - daylight) * (1 - daylight) + daylight * daylight)
  return {
    day: offsets.day + change * daylight,
    night: offsets.night + change * (1 - daylight)
  }
}

// The newest MEDIAN_READINGS readings, oldest first.
function recentReadings(recent, reading) {
  return recent.concat([reading]).slice(-MEDIAN_READINGS)
}

// The sensor counts whole lux, and in a dark room it flickers between 0, 1 and
// 2, where the curve is steepest. Light counts as changed when it moves this
// far from the level Lumos last acted on, or when every reading for a while
// has sat on the same side of it, which flicker never does but a slow dusk
// or a dimmer turned down step by step does.
var LUX_DEAD_BAND = 2
var DRIFT_READINGS = 10

// Consecutive readings above (positive) or below (negative) the settled lux.
function nextDrift(drift, settledLux, reading) {
  if (reading > settledLux) return Math.max(drift, 0) + 1
  if (reading < settledLux) return Math.min(drift, 0) - 1
  return 0
}

function lightChanged(settledLux, lux, drift) {
  return Math.abs(lux - settledLux) >= LUX_DEAD_BAND || Math.abs(drift) >= DRIFT_READINGS
}

function worthRamping(currentFraction, targetFraction) {
  return Math.abs(Math.cbrt(targetFraction) - Math.cbrt(currentFraction)) >= RAMP_THRESHOLD
}

// Smoothed in log space so a doubling of light moves it as far in a dim room
// as in a bright one.
function medianOf(readings) {
  var sorted = readings.slice().sort(function (a, b) { return a - b })
  return sorted[Math.floor(sorted.length / 2)]
}

// Starts from the first reading, then holds until a full median window exists,
// so a spike in the second reading after waking cannot pass.
function smoothLux(previous, recent) {
  var median = medianOf(recent)
  if (previous === null || previous === undefined) return median
  if (recent.length < MEDIAN_READINGS) return previous
  var smoothed = Math.log1p(previous) + LUX_SMOOTHING * (Math.log1p(median) - Math.log1p(previous))
  return Math.expm1(smoothed)
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch (error) {
    return null
  }
}

// A number, or a string holding one. Anything else (null, "", false) is unset.
function numberSetting(entry, key, low, high, fallback) {
  var raw = entry[key]
  var given = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
  var value = Number(raw)
  return given && isFinite(value) ? clamp(value, low, high) : fallback
}

// This plugin's entry in the plugins[] list of shell.json, or null when the
// file does not parse, such as mid-edit, so the last good settings stay.
// An empty file (or none) means defaults.
function settingsFrom(shellJsonText, pluginId) {
  var config = parseJson(shellJsonText)
  if (config === null && shellJsonText.trim() !== "") return null
  var entries = config && Array.isArray(config.plugins) ? config.plugins : []
  var entry = {}
  for (var i = 0; i < entries.length; i++)
    if (entries[i] && entries[i].id === pluginId) entry = entries[i]

  var minBrightness = numberSetting(entry, "minBrightness", 1, 100, DEFAULT_MIN_BRIGHTNESS)
  var fadeMinutes = numberSetting(entry, "fadeMinutes", -Infinity, Infinity, DEFAULT_FADE_MINUTES)
  return {
    minBrightness: minBrightness,
    // Night is never brighter than day
    nightMinBrightness: numberSetting(entry, "nightMinBrightness", 1, minBrightness, Math.min(DEFAULT_NIGHT_MIN_BRIGHTNESS, minBrightness)),
    nightFactor: numberSetting(entry, "nightFactor", 0.1, 1, DEFAULT_NIGHT_FACTOR),
    // Read as Sundown reads it, so the two plugins fade together
    fadeMinutes: fadeMinutes >= 1 ? fadeMinutes : DEFAULT_FADE_MINUTES
  }
}

// The location `omarchy weather location --set <name> <lat,lon>` stores.
function locationFrom(weatherJsonText) {
  var stored = parseJson(weatherJsonText)
  if (!stored || typeof stored.latitude !== "number" || typeof stored.longitude !== "number") return null
  return { latitude: stored.latitude, longitude: stored.longitude }
}

function parseDevices(devicesJsonText) {
  var devices = parseJson(devicesJsonText)
  return devices && devices.illuminance && devices.brightness && devices.panel && devices.max > 0 ? devices : null
}

var NO_OFFSETS = { day: 0, night: 0 }

function offsetsFrom(stateJsonText) {
  var stored = parseJson(stateJsonText) || {}
  return {
    day: typeof stored.day === "number" ? stored.day : 0,
    night: typeof stored.night === "number" ? stored.night : 0
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    worthRamping: worthRamping,
    lightChanged: lightChanged,
    nextDrift: nextDrift,
    LOWEST_FRACTION: LOWEST_FRACTION,
    sunTimes: sunTimes,
    daylightAt: daylightAt,
    daylightNow: daylightNow,
    floorAt: floorAt,
    curveAt: curveAt,
    targetFraction: targetFraction,
    NO_OFFSETS: NO_OFFSETS,
    offsetAt: offsetAt,
    learnOffsets: learnOffsets,
    recentReadings: recentReadings,
    medianOf: medianOf,
    smoothLux: smoothLux,
    settingsFrom: settingsFrom,
    locationFrom: locationFrom,
    parseDevices: parseDevices,
    offsetsFrom: offsetsFrom
  }
}
