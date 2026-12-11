const { app, BrowserWindow } = require('electron')

const PROBE_SIZE = 64
const PROBE_SETTLE_MS = 600
const PROBE_TIMEOUT_MS = 20_000
const COLOR_FLAG = '--probe-color='

function probeColorArgument() {
  const argument = process.argv.find(value => value.startsWith(COLOR_FLAG))
  return argument ? argument.slice(COLOR_FLAG.length) : 'rgb(255, 0, 0)'
}

function probeDocument(color) {
  return `<!doctype html><html style="width:100%;height:100%"><body style="margin:0;width:100%;height:100%;background:${color}"></body></html>`
}

app.disableHardwareAcceleration()
void app.whenReady().then(() => {
  const color = probeColorArgument()
  const window = new BrowserWindow({
    show: false,
    frame: false,
    width: PROBE_SIZE,
    height: PROBE_SIZE,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  let latest = { error: 'no-paint' }
  let settleTimer = 0
  const settle = () => {
    process.stdout.write(`PROBE ${JSON.stringify({ color, ...latest })}`)
    app.exit(0)
  }
  window.webContents.on('paint', (_event, _dirty, image) => {
    if (image.isEmpty()) {
      return
    }
    const size = image.getSize()
    const bitmap = image.toBitmap()
    const pixelAt = (x, y) => {
      const offset = (y * size.width + x) * 4
      return [bitmap[offset], bitmap[offset + 1], bitmap[offset + 2], bitmap[offset + 3]]
    }
    latest = {
      width: size.width,
      height: size.height,
      bytes: bitmap.length,
      bytesPerPixel: bitmap.length / (size.width * size.height),
      corner: pixelAt(1, 1),
      center: pixelAt(Math.floor(size.width / 2), Math.floor(size.height / 2))
    }
    if (!settleTimer) {
      settleTimer = setTimeout(settle, PROBE_SETTLE_MS)
    }
  })
  window.webContents.once('did-finish-load', () => window.webContents.startPainting())
  void window.loadURL(`data:text/html,${encodeURIComponent(probeDocument(color))}`)
  setTimeout(() => {
    process.stdout.write(`PROBE ${JSON.stringify({ color, error: 'timeout' })}`)
    app.exit(0)
  }, PROBE_TIMEOUT_MS)
})
