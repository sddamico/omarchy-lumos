process.env.TZ = "America/New_York"

const assert = require("node:assert/strict")
const { test } = require("node:test")
const Lumos = require("../Lumos.js")

const NEW_YORK = { latitude: 40.7128, longitude: -74.006 }
const TROMSO = { latitude: 69.6492, longitude: 18.9553 }
const ID = "sddamico.lumos"
const DEFAULTS = Lumos.settingsFrom("", ID)

function daylightInNewYork(iso) {
  return Lumos.daylightNow(new Date(iso), NEW_YORK, DEFAULTS)
}

// New York, December solstice: sunset 16:32 EST
const NOON = "2026-12-21T12:00:00-05:00"
const HALF_FADE = "2026-12-21T17:02:00-05:00"
const MIDNIGHT = "2026-12-21T23:30:00-05:00"

function targetInNewYork(lux, iso, offsets = Lumos.NO_OFFSETS) {
  return Lumos.targetFraction(lux, offsets, daylightInNewYork(iso), DEFAULTS)
}

test("the curve is 0 in the dark and reaches 1 in a bright room", () => {
  assert.equal(Lumos.curveAt(0), 0)
  assert.equal(Lumos.curveAt(1000), 1)
  assert.equal(Lumos.curveAt(50000), 1)
})

test("the curve rises with light", () => {
  const levels = [0, 1, 10, 50, 200, 600].map(lux => Lumos.curveAt(lux))
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i] > levels[i - 1], `${levels}`)
})

test("in the dark the target is the minimum brightness by day and the night minimum at full night", () => {
  assert.equal(targetInNewYork(0, NOON), 0.05)
  assert.ok(Math.abs(targetInNewYork(0, MIDNIGHT) - 0.03) < 1e-9)
})

test("night dims a lit room more than the floor", () => {
  const day = targetInNewYork(200, NOON)
  const night = targetInNewYork(200, MIDNIGHT)
  assert.ok(Math.abs(night - (0.03 + (day - 0.05) / 0.95 * 0.97 * DEFAULTS.nightFactor)) < 1e-9, `${day} ${night}`)
})

test("bright light at full night stops short of full brightness", () => {
  assert.ok(targetInNewYork(1000, MIDNIGHT) < 0.75)
  assert.equal(targetInNewYork(1000, NOON), 1)
})

test("night fades in over the hour after sunset", () => {
  const halfway = daylightInNewYork(HALF_FADE)
  assert.ok(halfway > 0.4 && halfway < 0.6, `${halfway}`)
  assert.equal(daylightInNewYork(MIDNIGHT), 0)
})

test("without coordinates night follows the clock, 21:00 to 07:00 with the same fades", () => {
  const at = time => Lumos.daylightNow(new Date(`2026-06-21T${time}:00-04:00`), null, DEFAULTS)
  assert.equal(at("12:00"), 1)
  assert.equal(at("21:30"), 0.5)
  assert.equal(at("23:30"), 0)
  assert.equal(at("03:00"), 0)
  assert.equal(at("06:30"), 0.5)
})

test("a polar night is night all day", () => {
  assert.equal(Lumos.daylightNow(new Date("2026-12-21T12:00:00+01:00"), TROMSO, DEFAULTS), 0)
})

test("night is judged by the sun at the location, whatever the time zone", () => {
  // Kiritimati (UTC+14) and Apia (UTC+13) sit about a day ahead of their solar time
  const KIRITIMATI = { latitude: 1.87, longitude: -157.47 }
  const APIA = { latitude: -13.83, longitude: -171.76 }
  assert.equal(Lumos.daylightNow(new Date("2026-06-15T12:00:00+14:00"), KIRITIMATI, DEFAULTS), 1)
  assert.equal(Lumos.daylightNow(new Date("2026-06-15T01:00:00+14:00"), KIRITIMATI, DEFAULTS), 0)
  assert.equal(Lumos.daylightNow(new Date("2026-06-15T12:00:00+13:00"), APIA, DEFAULTS), 1)
  assert.equal(Lumos.daylightNow(new Date("2026-06-15T12:00:00-04:00"), NEW_YORK, DEFAULTS), 1)
})

test("where the evening and morning fades overlap, daylight never jumps", () => {
  // Tromsø in mid-May: sunset near 23:59 and sunrise near 01:30, closer than two fades
  let previous = null
  for (let minute = 0; minute < 24 * 60; minute++) {
    const now = new Date(Date.UTC(2026, 4, 12, 12) + minute * 60000)
    const daylight = Lumos.daylightNow(now, TROMSO, DEFAULTS)
    if (previous !== null) assert.ok(Math.abs(daylight - previous) <= 1 / 60 + 1e-9, `${now.toISOString()}: ${previous} -> ${daylight}`)
    previous = daylight
  }
})

test("a step between day and night minimum in a dark room is worth a ramp", () => {
  assert.ok(Lumos.worthRamping(0.05, 0.03))
})

function driftAfter(settled, readings) {
  return readings.reduce((drift, reading) => Lumos.nextDrift(drift, settled, reading), 0)
}

test("dark-room sensor flicker between 0 and 2 lux is not a change in light", () => {
  const flicker = [0, 1, 2, 1, 0, 2, 1, 1, 0, 2, 0, 1]
  assert.ok(!Lumos.lightChanged(1, 0.4, driftAfter(1, flicker)))
  assert.ok(!Lumos.lightChanged(0, 1.9, driftAfter(0, [0, 1, 0, 2, 0, 1, 0, 1, 0, 2, 0])))
})

test("a jump of 2 lux or more is a change in light at once", () => {
  assert.ok(Lumos.lightChanged(0, 3, 1))
  assert.ok(Lumos.lightChanged(500, 300, -1))
})

test("light settling 1 lux away for ten readings is a change in light", () => {
  assert.ok(!Lumos.lightChanged(1, 0, driftAfter(1, Array(9).fill(0))))
  assert.ok(Lumos.lightChanged(1, 0, driftAfter(1, Array(10).fill(0))))
})

test("a small step in a bright room is not worth a ramp", () => {
  assert.ok(!Lumos.worthRamping(0.8, 0.83))
})

test("the learned offsets reproduce the brightness the person chose, by day, mid-fade and by night", () => {
  const earlier = { day: 0.1, night: -0.2 }
  for (const daylight of [1, 0.8, 0.5, 0.1, 0]) {
    const offsets = Lumos.learnOffsets(earlier, 0.42, 80, daylight, DEFAULTS)
    assert.ok(Math.abs(Lumos.targetFraction(80, offsets, daylight, DEFAULTS) - 0.42) < 1e-9, `${daylight}`)
  }
})

test("a choice made at night leaves the day alone, and the other way round", () => {
  const atNight = Lumos.learnOffsets(Lumos.NO_OFFSETS, 1, 1000, 0, DEFAULTS)
  assert.equal(atNight.day, 0)
  assert.equal(Lumos.targetFraction(0, atNight, 1, DEFAULTS), 0.05)

  const byDay = Lumos.learnOffsets(Lumos.NO_OFFSETS, 0.5, 0, 1, DEFAULTS)
  assert.equal(byDay.night, 0)
})

test("at full night a bright choice is kept, not capped by the night scale", () => {
  for (const chosen of [0.9, 1]) {
    const offsets = Lumos.learnOffsets(Lumos.NO_OFFSETS, chosen, 0, 0, DEFAULTS)
    assert.ok(Math.abs(Lumos.targetFraction(0, offsets, 0, DEFAULTS) - chosen) < 1e-9, `${chosen}`)
  }
})

test("the learned offset keeps adapting to light rather than pinning the level", () => {
  const offsets = Lumos.learnOffsets(Lumos.NO_OFFSETS, 0.42, 80, 1, DEFAULTS)
  assert.ok(Lumos.targetFraction(400, offsets, 1, DEFAULTS) > 0.42)
  assert.ok(Lumos.targetFraction(5, offsets, 1, DEFAULTS) < 0.42)
})

test("the target never leaves the 1% to 100% range", () => {
  assert.equal(Lumos.targetFraction(0, { day: -1, night: -1 }, 1, DEFAULTS), Lumos.LOWEST_FRACTION)
  assert.equal(Lumos.targetFraction(2000, { day: 0.5, night: 0.5 }, 1, DEFAULTS), 1)
})

function feed(lux, recent, readings) {
  for (const reading of readings) {
    recent = Lumos.recentReadings(recent, reading)
    lux = Lumos.smoothLux(lux, recent)
  }
  return { lux, recent }
}

test("a dip or spike of up to two readings leaves the smoothed lux unchanged", () => {
  const settled = feed(null, [], [500, 500, 500, 500, 500])
  for (const spike of [0, 50000]) {
    const { lux } = feed(settled.lux, settled.recent, [spike, spike, 500])
    assert.ok(Math.abs(lux - 500) < 1e-6, `${spike}: ${lux}`)
  }
})

test("a spike in the readings right after waking is held back", () => {
  assert.equal(feed(null, [], [5, 5000]).lux, 5)
  assert.equal(feed(null, [], [5, 5000, 5000, 5]).lux, 5)
})

test("a sustained change reaches its brightness within six seconds", () => {
  const settled = feed(null, [], [10, 10, 10, 10, 10])
  const { lux } = feed(settled.lux, settled.recent, [1000, 1000, 1000, 1000, 1000, 1000])
  const remaining = Lumos.curveAt(1000) - Lumos.curveAt(lux)
  assert.ok(!Lumos.worthRamping(Lumos.curveAt(lux), Lumos.curveAt(1000)), `${remaining}`)
})

test("settings default when unset and are clamped to their ranges", () => {
  assert.deepEqual(DEFAULTS, { minBrightness: 5, nightMinBrightness: 3, nightFactor: 0.7, fadeMinutes: 60 })

  const shellJson = JSON.stringify({ plugins: [{ id: ID, minBrightness: 0, nightMinBrightness: -4, nightFactor: 3, fadeMinutes: "90" }] })
  assert.deepEqual(Lumos.settingsFrom(shellJson, ID), { minBrightness: 1, nightMinBrightness: 1, nightFactor: 1, fadeMinutes: 90 })

  const unset = JSON.stringify({ plugins: [{ id: ID, minBrightness: null, nightMinBrightness: "", nightFactor: false, fadeMinutes: [] }] })
  assert.deepEqual(Lumos.settingsFrom(unset, ID), DEFAULTS)
})

test("with a long fade and no coordinates, night by the clock is continuous through midnight", () => {
  const settings = { ...DEFAULTS, fadeMinutes: 300 }
  let previous = null
  for (let minute = 0; minute < 24 * 60; minute++) {
    const now = new Date(new Date("2026-06-21T12:00:00-04:00").getTime() + minute * 60000)
    const daylight = Lumos.daylightNow(now, null, settings)
    if (previous !== null) assert.ok(Math.abs(daylight - previous) <= 1 / 300 + 1e-9, `${now}: ${previous} -> ${daylight}`)
    previous = daylight
  }
})

test("an unparseable shell.json keeps the last good settings; an empty one means defaults", () => {
  assert.equal(Lumos.settingsFrom('{"plugins": [', ID), null)
  assert.deepEqual(Lumos.settingsFrom("", ID), DEFAULTS)
})

test("the night minimum never exceeds the day minimum", () => {
  const above = JSON.stringify({ plugins: [{ id: ID, minBrightness: 3, nightMinBrightness: 8 }] })
  assert.equal(Lumos.settingsFrom(above, ID).nightMinBrightness, 3)
  const lowDay = JSON.stringify({ plugins: [{ id: ID, minBrightness: 2 }] })
  assert.equal(Lumos.settingsFrom(lowDay, ID).nightMinBrightness, 2)
})

test("fadeMinutes below 1 falls back to the default, as Sundown reads it", () => {
  const fade = minutes => Lumos.settingsFrom(JSON.stringify({ plugins: [{ id: ID, fadeMinutes: minutes }] }), ID).fadeMinutes
  assert.equal(fade(0), 60)
  assert.equal(fade(2000), 2000)
})

test("a missing or corrupt state file means no offsets", () => {
  assert.deepEqual(Lumos.offsetsFrom(""), Lumos.NO_OFFSETS)
  assert.deepEqual(Lumos.offsetsFrom("{"), Lumos.NO_OFFSETS)
  assert.deepEqual(Lumos.offsetsFrom('{"day":-0.2,"night":"x"}'), { day: -0.2, night: 0 })
})
