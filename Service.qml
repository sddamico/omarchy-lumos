import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import "Lumen.js" as Lumen

// A backlight value Lumen did not write means the person changed it, and the
// difference from the curve becomes their offset for the day or the night.
Item {
  id: root

  // Injected by omarchy-shell's service loader.
  property var shell: null
  property var manifest: null

  readonly property string pluginId: "sddamico.lumen"
  readonly property string home: Quickshell.env("HOME")
  readonly property int rampSteps: 20

  property var settings: Lumen.settingsFrom("", pluginId)
  property var location: null
  property bool warnedNoLocation: false
  property var devices: null
  property var offsets: Lumen.NO_OFFSETS
  property bool stateLoaded: false
  property bool screenOn: true
  property real lastLineAt: 0
  property var lux: null
  property var settledLux: null
  property int drift: 0
  property var recent: []
  property var lastApplied: null
  property bool ramping: false

  function pluginFile(name) {
    // Qt percent-encodes the URL, so a path with a space would not be found
    return decodeURIComponent(String(Qt.resolvedUrl(name)).replace(/^file:\/\//, ""))
  }

  function warnNoLocation() {
    if (warnedNoLocation) return
    console.warn("lumen: no coordinates, so night follows the clock (21:00 to 07:00); for the sun, set them with: omarchy weather location --set <name> <lat,lon>")
    warnedNoLocation = true
  }

  function daylight() {
    return Lumen.daylightNow(new Date(), location, settings)
  }

  function saveOffsets() {
    stateFile.setText(JSON.stringify(offsets) + "\n")
  }

  // Lid closed, locked or idle: the panel is off and nobody sees the backlight.
  // The smoothed lux is dropped so the first reading after waking counts in
  // full, and the panel may restore a slightly different backlight value.
  // Suspend freezes the reader without an "off" line, so a gap between lines
  // counts as the panel having been off.
  function evaluate(line) {
    var now = Date.now()
    var resumed = now - lastLineAt > 5000
    lastLineAt = now

    screenOn = line !== "off"
    if (!screenOn || resumed) {
      forgetReadings()
      return
    }

    var fields = line.split(" ")
    var reading = Number(fields[0])
    var current = Number(fields[1])
    var readingLux = (reading + devices.offset) * devices.scale
    recent = Lumen.recentReadings(recent, readingLux)
    lux = Lumen.smoothLux(lux, recent)
    if (settledLux !== null) drift = Lumen.nextDrift(drift, settledLux, readingLux)
    if (ramping) return

    var daylightNow = daylight()

    // Raw backlight steps are fine enough that only a person's change moves it
    // more than a rounding error away from what Lumen wrote. They judged the
    // light as it is now, so smoothing catches up at once rather than pulling
    // their choice back as it settles.
    if (lastApplied !== null && Math.abs(current - lastApplied) > devices.max * 0.005) {
      settle(Lumen.medianOf(recent))
      offsets = Lumen.learnOffsets(offsets, current / devices.max, lux, daylightNow, settings)
      saveOffsets()
    }
    lastApplied = current

    // A change in light has to be real and visible to be worth a ramp, and the
    // ramp goes to the light as it is now rather than the lagging average, so
    // one ramp lands where the light settled. Everything else (the night fade,
    // a settings change) moves the backlight continuously at the light level
    // last acted on, one imperceptible step a second.
    var target = Math.round(Lumen.targetFraction(lux, offsets, daylightNow, settings) * devices.max)
    if (settledLux === null
        || (Lumen.lightChanged(settledLux, lux, drift) && Lumen.worthRamping(current / devices.max, target / devices.max)))
      settle(Lumen.medianOf(recent))
    target = Math.round(Lumen.targetFraction(settledLux, offsets, daylightNow, settings) * devices.max)
    if (target === current) return

    // Only the smallest moves, such as a fade's, go in one write
    var steps = Math.abs(target - current) > devices.max * 0.005 ? rampSteps : 1
    ramping = true
    rampProcess.command = [pluginFile("bin/lumen-ramp"), devices.backlight, devices.brightness, String(current), String(target), String(steps)]
    rampProcess.running = true
  }

  function settle(settledAt) {
    lux = settledAt
    settledLux = settledAt
    drift = 0
  }

  function forgetReadings() {
    lux = null
    settledLux = null
    drift = 0
    recent = []
    lastApplied = null
  }

  function startSensor() {
    if (devices && stateLoaded && !sensorProcess.running) sensorProcess.running = true
  }

  onDevicesChanged: startSensor()
  onStateLoadedChanged: startSensor()

  // The scoped plugin API only exposes the bar subtree of shell.json, so a
  // service without a bar widget reads its own plugins[] entry from the file.
  FileView {
    path: root.home + "/.config/omarchy/shell.json"
    watchChanges: true
    onFileChanged: reload()
    onLoaded: {
      var parsed = Lumen.settingsFrom(text(), root.pluginId)
      if (parsed) root.settings = parsed
    }
    onLoadFailed: root.settings = Lumen.settingsFrom("", root.pluginId)
  }

  FileView {
    id: weatherFile
    path: root.home + "/.local/state/omarchy/settings/weather.json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      root.location = Lumen.locationFrom(text())
      if (!root.location) root.warnNoLocation()
    }
    onLoadFailed: {
      root.warnNoLocation()
      root.location = null
      weatherRetry.start()
    }
  }

  // A file that does not exist yet cannot be watched, so look again until the
  // weather location is first set
  Timer {
    id: weatherRetry
    interval: 60 * 1000
    onTriggered: weatherFile.reload()
  }

  FileView {
    id: stateFile
    path: root.home + "/.local/state/lumen.json"
    printErrors: false
    atomicWrites: true
    onLoaded: {
      root.offsets = Lumen.offsetsFrom(text())
      root.stateLoaded = true
    }
    onLoadFailed: root.stateLoaded = true
  }

  Process {
    running: true
    command: [root.pluginFile("bin/lumen-devices")]
    stdout: StdioCollector {
      onStreamFinished: root.devices = Lumen.parseDevices(text)
    }
    stderr: StdioCollector {
      onStreamFinished: if (text.trim()) console.warn(text.trim())
    }
  }

  Process {
    id: sensorProcess
    command: root.devices ? [root.pluginFile("bin/lumen-sensor"), root.devices.illuminance, root.devices.panel, root.devices.brightness] : []
    stdout: SplitParser {
      onRead: line => root.evaluate(line.trim())
    }
    stderr: SplitParser {
      onRead: line => console.warn(line)
    }
    onExited: {
      root.forgetReadings()
      sensorRestart.start()
    }
  }

  Timer {
    id: sensorRestart
    interval: 5000
    onTriggered: root.startSensor()
  }

  // The ramp prints the last value it wrote, which is less than the target
  // when a brightness key interrupted it
  Process {
    id: rampProcess
    stdout: StdioCollector {
      onStreamFinished: {
        var written = Number(text.trim())
        root.lastApplied = text.trim() !== "" && isFinite(written) ? written : null
        root.ramping = false
      }
    }
    stderr: StdioCollector {
      onStreamFinished: if (text.trim()) console.warn(text.trim())
    }
  }

  ShellIpc {
    target: "lumen"

    function status(): string {
      var daylight = root.daylight()
      return JSON.stringify({
        devices: root.devices,
        screenOn: root.screenOn,
        lux: root.lux,
        daylight: daylight,
        offsets: root.offsets,
        settledLux: root.settledLux,
        target: root.settledLux === null ? null : Lumen.targetFraction(root.settledLux, root.offsets, daylight, root.settings),
        settings: root.settings
      })
    }

    function reset(): string {
      root.offsets = Lumen.NO_OFFSETS
      root.saveOffsets()
      return "offsets reset"
    }
  }
}
