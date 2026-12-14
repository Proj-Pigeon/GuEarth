const { app, BrowserWindow } = require('electron')

const targetWidth = Number(process.argv[2] ?? 1920)
const targetHeight = Number(process.argv[3] ?? 1080)
const BOOTSTRAP_WIDTH = 640
const BOOTSTRAP_HEIGHT = 360
const PAGE =
  'data:text/html,<body style="margin:0;background:%2300ff00"><div style="position:fixed;inset:0;background:%2300ff00"></div></body>'

function keepProbeAliveUntilFinish() {}

app.on('window-all-closed', keepProbeAliveUntilFinish)

void app.whenReady().then(() => {
  const window = new BrowserWindow({
    show: false,
    frame: false,
    width: BOOTSTRAP_WIDTH,
    height: BOOTSTRAP_HEIGHT,
    webPreferences: { offscreen: true, backgroundThrottling: false }
  })
  window.setContentSize(targetWidth, targetHeight)
  const content = window.getContentSize()
  let done = false
  const finish = result => {
    if (done) {
      return
    }
    done = true
    console.log(`PROBE ${JSON.stringify(result)}`)
    if (!window.isDestroyed()) {
      window.destroy()
    }
    app.quit()
  }
  window.webContents.on('paint', (_event, _dirty, image) => {
    if (image.isEmpty()) {
      return
    }
    const size = image.getSize()
    if (size.width <= 0 || size.height <= 0) {
      return
    }
    const bitmap = image.toBitmap()
    const expectedBytes = size.width * size.height * 4
    const stride = bitmap.length / size.height
    const pixelAt = (x, y) => {
      const offset = y * stride + x * 4
      return [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]]
    }
    finish({
      target: { width: targetWidth, height: targetHeight },
      content: { width: content[0], height: content[1] },
      paint: { width: size.width, height: size.height },
      corners: [
        pixelAt(0, 0),
        pixelAt(size.width - 1, 0),
        pixelAt(0, size.height - 1),
        pixelAt(size.width - 1, size.height - 1)
      ],
      bitmapBytes: bitmap.length,
      expectedBytes
    })
  })
  window.webContents.on('did-finish-load', () => {
    window.webContents.startPainting()
    window.webContents.setFrameRate(10)
  })
  void window.loadURL(PAGE)
  setTimeout(
    () => finish({ target: { width: targetWidth, height: targetHeight }, timeout: true }),
    15_000
  )
})
