// 探针：验证离屏录制窗口能否真正达到目标采集尺寸。
// 由 tests/offscreen-window.test.mjs 拉起，也可直接运行：
// 直接运行 electron tests/fixtures/offscreen-window-probe.cjs 1920 1080
const { app, BrowserWindow } = require('electron')

const targetWidth = Number(process.argv[2] ?? 1920)
const targetHeight = Number(process.argv[3] ?? 1080)
const BOOTSTRAP_WIDTH = 640
const BOOTSTRAP_HEIGHT = 360
const PAGE =
  'data:text/html,<body style="margin:0;background:%2300ff00"><div style="position:fixed;inset:0;background:%2300ff00"></div></body>'

app.on('window-all-closed', () => {
  // 探针由 finish() 主动退出，不要跟随窗口关闭
})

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
    try {
      window.destroy()
    } catch {
      // 窗口可能已被销毁，忽略
    }
    app.quit()
  }
  window.webContents.on('paint', (_event, _dirty, image) => {
    const size = image.getSize()
    const bitmap = image.toBitmap()
    const stride = bitmap.length / size.height
    const pixelAt = (x, y) => {
      const offset = y * stride + x * 4
      return [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]]
    }
    finish({
      target: { width: targetWidth, height: targetHeight },
      content: { width: content[0], height: content[1] },
      paint: { width: size.width, height: size.height },
      corner: pixelAt(0, 0)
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
