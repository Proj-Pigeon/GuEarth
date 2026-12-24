import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { test } from 'vite-plus/test'

import { offscreenVideoEncoderArgs } from '../src/main/ffmpeg.ts'

const mainSource = (
  await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8')
).replaceAll('\r\n', '\n')
const preloadSource = await readFile(new URL('../src/preload/index.ts', import.meta.url), 'utf8')
const viteSource = await readFile(new URL('../electron.vite.config.ts', import.meta.url), 'utf8')
const offscreenHtml = await readFile(
  new URL('../src/renderer/offscreen.html', import.meta.url),
  'utf8'
)
const offscreenSource = await readFile(
  new URL('../src/renderer/src/offscreen.tsx', import.meta.url),
  'utf8'
)
const scenePlayerSource = await readFile(
  new URL('../src/renderer/src/composables/useScenePlayer.ts', import.meta.url),
  'utf8'
)
const windSource = await readFile(
  new URL('../src/renderer/src/components/WindParticles.tsx', import.meta.url),
  'utf8'
)
const thematicLayersSource = await readFile(
  new URL('../src/renderer/src/composables/useThematicLayers.ts', import.meta.url),
  'utf8'
)
const ffmpegSource = await readFile(new URL('../src/main/ffmpeg.ts', import.meta.url), 'utf8')
const offscreenFramesSource = await readFile(
  new URL('../src/main/offscreenFrames.ts', import.meta.url),
  'utf8'
)

test('offscreen recording has an isolated Cesium entry', () => {
  assert.match(viteSource, /offscreen: resolve\('src\/renderer\/offscreen\.html'\)/)
  assert.match(offscreenHtml, /src="\/src\/offscreen\.tsx"/)
  assert.match(offscreenSource, /requestRenderMode: true/)
  assert.match(offscreenSource, /async function play\(script: OffscreenRecordingScript\)/)
  assert.match(offscreenSource, /viewer\.camera\.flyTo/)
  assert.match(
    offscreenSource,
    /guEarthOffscreenRecorder: \{\r?\n\s+play,\r?\n\s+prepare,\r?\n\s+next,\r?\n\s+skipPrewarm: requestSkipPrewarm,\r?\n\s+setPrewarmQuality\r?\n\s+\}/
  )
  assert.match(offscreenSource, /createRoot\(overlayLayer\)/)
})

test('the recording window survives background throttling and keeps explicit frame and scene timers', () => {
  assert.match(mainSource, /backgroundThrottling: false/)
  assert.match(mainSource, /offscreen: true/)
  assert.match(mainSource, /window\.webContents\.setFrameRate\(targetFps\)/)
  assert.match(mainSource, /window\.webContents\.on\('paint'/)
  assert.match(
    scenePlayerSource,
    /if \(timeoutMs !== null\) \{\r?\n\s+advanceTimer = setTimeout\(\(\) => advanceResolver\?\.\(\), timeoutMs\)\r?\n\s+\}/
  )
})

test('AI lesson recording encodes through the main-process offscreen encoder', () => {
  assert.match(scenePlayerSource, /await window\.guEarth\.recordings\.offscreenEncode\(script\)/)
  assert.doesNotMatch(scenePlayerSource, /MediaRecorder/)
})

test('the visible window mirrors the recorded lesson without breaking annotation saves', () => {
  assert.match(scenePlayerSource, /current\.camera\.cancelFlight\(\)/)
  assert.match(scenePlayerSource, /addTransientShape\(\r?\n\s+transientMirrorShape\(/)
  assert.match(
    scenePlayerSource,
    /clearMirrorShapes\(\)\r?\n\s+scenesStore\.setPresenting\(false\)/
  )
  assert.match(scenePlayerSource, /const mirrored = scenes\[progress\.sceneIndex\]/)
  assert.match(
    scenePlayerSource,
    /if \(mirrored\) \{\r?\n\s+mirrorScene\(mirrored, script\.annotations, progress\.sceneIndex, script\.centerTarget\)\r?\n\s+\}/
  )
  assert.doesNotMatch(scenePlayerSource, /function referencedShapeIds\(/)
})

test('the visible window keeps the ordinary render policy during recording', () => {
  assert.match(
    scenePlayerSource,
    /recording: true\r?\n\s+\}\)\r?\n\s+scenesStore\.setPresenting\(true\)\r?\n\s+scenesStore\.setRecording\(\{\r?\n\s+state: 'preparing'/
  )
  const recordVideoBody = scenePlayerSource.slice(
    scenePlayerSource.indexOf('async function recordVideo'),
    scenePlayerSource.indexOf('async function previewScene')
  )
  assert.doesNotMatch(recordVideoBody, /enableRecordingRender\(\)/)
  assert.doesNotMatch(recordVideoBody, /disableRecordingRender\(\)/)
})

test('offscreen recording captures at the output size and pipes raw frames into the encoder', () => {
  assert.doesNotMatch(mainSource, /offscreenCaptureSize/)
  assert.doesNotMatch(mainSource, /workAreaSize/)
  assert.match(
    mainSource,
    /function createRecorderWindowSizedForOutput\(width: number, height: number\): BrowserWindow/
  )
  assert.match(
    mainSource,
    /frame: false,\r?\n\s+width: OFFSCREEN_BOOTSTRAP_WIDTH,\r?\n\s+height: OFFSCREEN_BOOTSTRAP_HEIGHT,/
  )
  assert.match(mainSource, /window\.setContentSize\(width, height\)/)
  assert.match(mainSource, /createRecorderWindowSizedForOutput\(script\.width, script\.height\)/)
  assert.doesNotMatch(mainSource, /image\.resize\(/)
  assert.match(mainSource, /const bitmap = image\.toBitmap\(\)/)
  assert.match(mainSource, /bitmap\.length !== size\.width \* size\.height \* 4/)
  assert.match(mainSource, /'-f',\r?\n\s+'rawvideo',\r?\n\s+'-pixel_format',\r?\n\s+'bgra',/)
  assert.match(mainSource, /'-video_size',\r?\n\s+`\$\{width\}x\$\{height\}`,/)
  assert.match(mainSource, /'-i',\r?\n\s+'pipe:0',/)
  assert.match(
    mainSource,
    /const resamplesToOutput = width !== script\.width \|\| height !== script\.height/
  )
  assert.match(
    mainSource,
    /\.\.\.\(videoFilters\.length > 0 \? \['-vf', videoFilters\.join\(','\)\] : \[\]\)/
  )
  assert.match(
    mainSource,
    /`scale=\$\{script\.width\}:\$\{script\.height\}:force_original_aspect_ratio=decrease:flags=lanczos`,/
  )
  assert.match(
    mainSource,
    /`pad=\$\{script\.width\}:\$\{script\.height\}:\(ow-iw\)\/2:\(oh-ih\)\/2:color=black`/
  )
  assert.match(
    mainSource,
    /if \(captureLogged && \(size\.width !== capturedWidth \|\| size\.height !== capturedHeight\)\) \{\r?\n\s+sizeVariedFrames \+= 1\r?\n\s+return\r?\n\s+\}/
  )
  assert.match(mainSource, /离屏采集尺寸在录制中发生变化，已丢弃尺寸不一致的帧/)
  assert.match(
    mainSource,
    /offscreenVideoEncoderArgs\(\s*normalizePerformanceMode\(script\.performanceMode\),\s*outputFps\s*\)/
  )
  assert.match(mainSource, /logger\.info\(\r?\n\s+'recording',\r?\n\s+`离屏采集/)
  assert.doesNotMatch(mainSource, /toJPEG/)
  assert.doesNotMatch(mainSource, /frames\.txt/)
  assert.doesNotMatch(mainSource, /image2pipe/)
})

test('offscreen recording writes every frame to the encoder stdin with backpressure', () => {
  assert.match(
    mainSource,
    /function encodeOffscreenRecording\(script: OffscreenRecordingScript\): Promise<RecordingSaveResult>/
  )
  assert.match(mainSource, /await frameWrite/)
  assert.match(mainSource, /image\.isEmpty\(\)/)
  assert.match(mainSource, /import \{ writeRawVideoFrame \} from '\.\/offscreenFrames'/)
  assert.match(offscreenFramesSource, /export function writeRawVideoFrame\(/)
  assert.match(offscreenFramesSource, /stdin\.write\(frame, error => \{\r?\n\s+if \(error\) \{/)
  assert.match(mainSource, /activeEncoder\(\)\?\.stdin\?\.end\(\)/)
  assert.match(
    mainSource,
    /const code = await \(\s*\(encoderExit as Promise<number \| null> \| null\) \?\? Promise\.resolve\(null\)\s*\)/
  )
  assert.doesNotMatch(mainSource, /writeFile\(join\(frameDirectory/)
})

test('offscreen recording gates capture without stalling the paint stream and keeps the timeline', () => {
  assert.match(mainSource, /const OFFSCREEN_MAX_PENDING_RAW_FRAMES = 6/)
  assert.match(
    mainSource,
    /if \(settled \|\| !capturing \|\| image\.isEmpty\(\)\) \{\r?\n\s+return\r?\n\s+\}\r?\n\s+const captureTimeMs = Date\.now\(\) - recordingStartedAt\r?\n\s+const movingAtCapture = motionTracker\.isMoving\(\)\r?\n\s+if \(pendingFrames >= OFFSCREEN_MAX_PENDING_RAW_FRAMES\) \{\r?\n\s+droppedFrames \+= 1\r?\n\s+deferredFrame = \{\r?\n\s+image,\r?\n\s+captureTimeMs,\r?\n\s+moving: movingAtCapture\r?\n\s+\}/
  )
  assert.doesNotMatch(mainSource, /droppedFrames \+= 1\r?\n\s+const frame = image\.toJPEG/)
  assert.match(mainSource, /import type \{ NativeImage \} from 'electron'/)
  assert.match(
    mainSource,
    /let deferredFrame: \{ image: NativeImage; captureTimeMs: number; moving: boolean \} \| null =\r?\n\s+null/
  )
  assert.match(
    mainSource,
    /const queueRawFrame = \(\r?\n\s+image: NativeImage,\r?\n\s+captureTimeMs: number,\r?\n\s+movingAtCapture: boolean\r?\n\s+\): void => \{/
  )
  assert.match(mainSource, /motionTracker\.recordFrame\(movingAtCapture\)/)
  assert.match(mainSource, /queueRawFrame\(image, captureTimeMs, movingAtCapture\)/)
  assert.match(mainSource, /pendingFrames \+= 1/)
  assert.match(
    mainSource,
    /\.finally\(\(\) => \{\r?\n\s+pendingFrames -= 1\r?\n\s+if \(settled\) \{\r?\n\s+deferredFrame = null\r?\n\s+return\r?\n\s+\}\r?\n\s+if \(deferredFrame && pendingFrames < OFFSCREEN_MAX_PENDING_RAW_FRAMES\) \{\r?\n\s+const waiting = deferredFrame\r?\n\s+deferredFrame = null\r?\n\s+queueRawFrame\(waiting\.image, waiting\.captureTimeMs, waiting\.moving\)\r?\n\s+\}\r?\n\s+\}\)/
  )
  assert.match(
    mainSource,
    /window\.webContents\.stopPainting\(\)\r?\n\s+await frameWrite\r?\n\s+let pending = pendingFrames\r?\n\s+while \(pending > 0\) \{\r?\n\s+await frameWrite\r?\n\s+pending = pendingFrames\r?\n\s+\}\r?\n\s+if \(settled\) \{\r?\n\s+return\r?\n\s+\}\r?\n\s+const tailFrame = lastFrame as Buffer \| null\r?\n\s+const tailSlots = offscreenTailSlots\(recordingElapsedMs, emittedSlots, outputFps\)/
  )
  assert.doesNotMatch(mainSource, /oxlint-disable-next-line eslint\/no-unmodified-loop-condition/)
  assert.doesNotMatch(offscreenSource, /function requestRender\(\): void/)
  assert.doesNotMatch(mainSource, /frameWriting/)
  assert.match(mainSource, /丢弃 \$\{droppedFrames\} 帧并以重复帧补齐时长/)
  assert.match(
    mainSource,
    /const gapSlots = offscreenFrameSlots\(captureTimeMs, emittedSlots, outputFps\)/
  )
  assert.match(mainSource, /const gapFrame = previousFrame \?\? bitmap/)
  assert.match(mainSource, /await writeRawVideoFrame\(activeEncoder\(\), gapFrame, gapSlots\)/)
  assert.match(mainSource, /emittedSlots \+= gapSlots \+ 1/)
  assert.match(
    mainSource,
    /const tailSlots = offscreenTailSlots\(recordingElapsedMs, emittedSlots, outputFps\)/
  )
  assert.match(
    mainSource,
    /const measuredFps = offscreenFrameRate\(frameIndex, recordingElapsedMs\)/
  )
  assert.match(mainSource, /OFFSCREEN_MIN_FLUENT_FPS/)
})

test('offscreen rendering cannot hang the recorder forever', () => {
  assert.match(
    mainSource,
    /function withOffscreenTimeout<T>\(task: Promise<T>, timeoutMs: number, message: string\): Promise<T>/
  )
  assert.match(
    mainSource,
    /await withOffscreenTimeout\(\r?\n\s+window\.webContents\.executeJavaScript\(\r?\n\s+`window\.guEarthOffscreenRecorder\.prepare/
  )
  assert.match(mainSource, /offscreenSceneDurationMs\(script\) \+ OFFSCREEN_PLAY_TIMEOUT_MARGIN_MS/)
  assert.match(mainSource, /离屏渲染超时，已中止录制/)
  assert.match(mainSource, /离屏渲染初始化超时，已中止录制/)
})

test('offscreen rendering prepares the first scene before capturing', () => {
  assert.match(
    offscreenSource,
    /async function prepare\(script: OffscreenRecordingScript\): Promise<void>/
  )
  assert.match(offscreenSource, /await waitTilesLoaded\(OFFSCREEN_PREPARE_TILE_TIMEOUT_MS\)/)
  assert.match(offscreenSource, /if \(viewer\.scene\.globe\.tilesLoaded\)/)
})

test('offscreen recording cleans stale temporary directories', () => {
  assert.match(
    mainSource,
    /async function removeStaleOffscreenDirectories\(directory: string\): Promise<void>/
  )
  assert.match(mainSource, /await removeStaleOffscreenDirectories\(directory\)/)
  assert.match(mainSource, /mkdtemp\(join\(directory, OFFSCREEN_TEMP_PREFIX\)\)/)
})

test('offscreen recording resolves the bundled LGPL encoder without the retired installer package', () => {
  assert.match(
    mainSource,
    /import \{\r?\n\s*assertOffscreenRecordingSupported,\r?\n\s*offscreenVideoEncoderArgs,\r?\n\s*resolveFfmpegBinary\r?\n\s*\} from '\.\/ffmpeg'/
  )
  assert.match(
    mainSource,
    /function ffmpegPath\(\): string \{\s+return resolveFfmpegBinary\(app\.getAppPath\(\), process\.resourcesPath, app\.isPackaged\)\s+\}/
  )
  assert.doesNotMatch(mainSource, /@ffmpeg-installer/)
  assert.doesNotMatch(mainSource, /createRequire/)
})

test('the bundled encoder encodes H.264 with libopenh264 and keeps libx264 out', () => {
  assert.match(
    ffmpegSource,
    /export function offscreenVideoEncoderArgs\(mode: PerformanceMode, fps: number\): string\[\]/
  )
  assert.match(ffmpegSource, /if \(mode === 'fluent'\) \{\r?\n\s*return 4_000_000/)
  assert.match(ffmpegSource, /if \(mode === 'quality'\) \{\r?\n\s*return 12_000_000/)
  assert.match(ffmpegSource, /return 8_000_000/)
  assert.doesNotMatch(ffmpegSource, /\[mode\]/)
  assert.match(ffmpegSource, /'-c:v',\r?\n\s*'libopenh264',\r?\n\s*'-profile:v',\r?\n\s*'high',/)
  assert.match(
    ffmpegSource,
    /export function resolveFfmpegBinary\(\r?\n\s*appPath: string,\r?\n\s*resourcesPath: string,\r?\n\s*packaged: boolean,\r?\n\s*platform: string = process\.platform\r?\n\s*\): string/
  )
  assert.doesNotMatch(ffmpegSource, /libx264/)
  assert.match(ffmpegSource, /'-b:v',\r?\n\s*String\(bitrate\),\r?\n\s*'-g',/)
  assert.match(
    mainSource,
    /'-an',\s*\.\.\.offscreenVideoEncoderArgs\(\s*normalizePerformanceMode\(script\.performanceMode\),\s*outputFps\s*\),\s*'-pix_fmt',\s*'yuv420p',\s*'-movflags',\s*'\+faststart'/
  )
})

test('the encoder bitrate tiers by performance mode and the GOP tracks the frame rate', () => {
  const argumentAfter = (flag, mode, fps) => {
    const args = offscreenVideoEncoderArgs(mode, fps)
    return args[args.indexOf(flag) + 1]
  }
  assert.equal(argumentAfter('-b:v', 'fluent', 30), '4000000')
  assert.equal(argumentAfter('-b:v', 'balanced', 30), '8000000')
  assert.equal(argumentAfter('-b:v', 'quality', 30), '12000000')
  assert.equal(argumentAfter('-g', 'balanced', 24), '48')
  assert.equal(argumentAfter('-g', 'balanced', 30), '60')
  assert.equal(argumentAfter('-g', 'balanced', 60), '120')
  assert.equal(argumentAfter('-g', 'balanced', Number.NaN), '60')
  assert.equal(argumentAfter('-g', 'balanced', 0), '60')
  assert.equal(argumentAfter('-g', 'balanced', -10), '60')
})

test('offscreen recording applies the authored terrain and scene state', () => {
  assert.match(offscreenSource, /viewer\.terrainProvider = await create\(\)/)
  assert.match(
    offscreenSource,
    /viewer\.scene\.verticalExaggeration = Math\.min\(5, Math\.max\(1, terrain\.exaggeration\)\)/
  )
  assert.match(offscreenSource, /currentTitle = script\.title/)
  assert.match(offscreenSource, /currentNarration = scene\.narration/)
  assert.match(offscreenSource, /addAnnotations\(script, scene\.id\)/)
  assert.match(offscreenSource, /climateStore\.setOverlay/)
  assert.match(offscreenSource, /solarStore\.setDate/)
  assert.match(
    scenePlayerSource,
    /terrain: \{\r?\n\s+providerId: globeStore\.terrainProviderId,\r?\n\s+exaggeration: globeStore\.terrainExaggeration,\r?\n\s+lighting: globeStore\.terrainLighting\r?\n\s+\}/
  )
  assert.match(mainSource, /terrain: normalizeOffscreenTerrain\(value\.terrain\)/)
})

test('offscreen recording shares the camera and prewarm logic with the player', () => {
  assert.match(offscreenSource, /from '\.\/lib\/sceneCamera'/)
  assert.doesNotMatch(offscreenSource, /from '\.\/composables\/useScenePlayer'/)
  assert.match(scenePlayerSource, /from '@renderer\/lib\/sceneCamera'/)
  assert.match(offscreenSource, /sceneCameraView\(camera, centerTarget\)/)
  assert.match(scenePlayerSource, /sceneCameraView\(rawCamera, centerTarget\)/)
  assert.match(offscreenSource, /centerTarget = script\.centerTarget/)
  assert.match(scenePlayerSource, /centerTarget: true,/)
  assert.match(mainSource, /centerTarget: value\.centerTarget === true,/)
})

test('a queued next-scene press does not swallow the first recorded scene', () => {
  assert.match(
    offscreenSource,
    /async function play\(script: OffscreenRecordingScript\): Promise<void> \{\r?\n\s+document\.title = script\.title \|\| 'GuEarth Offscreen Recorder'\r?\n\s+advancePending = false/
  )
  assert.match(
    offscreenSource,
    /async function prepare\(script: OffscreenRecordingScript\): Promise<void> \{[\s\S]*?advancePending = false/
  )
})

test('offscreen recording keeps the player controls interactive', () => {
  assert.match(scenePlayerSource, /offscreenRecordingActive = true/)
  assert.match(
    scenePlayerSource,
    /if \(offscreenRecordingActive\) \{\r?\n\s+window\.guEarth\.recordings\.offscreenNext\(\)/
  )
  assert.match(offscreenSource, /function next\(\): void \{\r?\n\s+advancePending = true/)
  assert.match(
    mainSource,
    /forwardOffscreenCommand\(event, 'window\.guEarthOffscreenRecorder\.next\(\)'\)/
  )
  assert.match(
    mainSource,
    /function forwardOffscreenCommand\(event: Electron\.IpcMainEvent, expression: string\): void/
  )
})

test('offscreen recording prewarms every scene view before capturing', () => {
  assert.match(
    offscreenSource,
    /async function prewarm\(script: OffscreenRecordingScript, views: PrewarmView\[\]\): Promise<void>/
  )
  assert.match(offscreenSource, /const views = recordingPrewarmViews\(script\.scenes\)/)
  assert.match(
    offscreenSource,
    /reportProgress\('preparing', index \+ 1, views\.length, timedOut\)/
  )
  assert.match(
    offscreenSource,
    /viewer\.scene\.globe\.maximumScreenSpaceError = config\.screenSpaceError/
  )
  assert.match(offscreenSource, /requestSkipPrewarm/)
  assert.match(offscreenSource, /setPrewarmQuality/)
  assert.match(scenePlayerSource, /prewarmQuality: scenesStore\.recording\.prewarmQuality/)
  assert.match(scenePlayerSource, /prewarmStep: progress\.sceneIndex/)
})

test('prewarm detail bias is scoped to preparation', () => {
  assert.match(
    offscreenSource,
    /const originalScreenSpaceError = viewer\.scene\.globe\.maximumScreenSpaceError/
  )
  assert.match(
    offscreenSource,
    /finally \{\r?\n\s+viewer\.scene\.globe\.maximumScreenSpaceError = originalScreenSpaceError/
  )
  assert.match(
    offscreenSource,
    /loaded = await waitTilesLoaded\(Math\.max\(0, Math\.min\(config\.viewTimeoutMs, remainingBudget\)\)\)/
  )
})

test('offscreen preparation is observable in the main process log', () => {
  assert.match(mainSource, /离屏渲染准备完成，耗时/)
  assert.match(
    mainSource,
    /预热视角 \$\{Math\.round\(sceneIndex\)\}\/\$\{Math\.round\(totalScenes\)\}/
  )
  assert.match(mainSource, /部分录制视角的高清瓦片未在预加载预算内完成/)
})

test('cancelling offscreen recording settles as a normal result', () => {
  assert.match(
    mainSource,
    /const cancel = \(\): void => \{\r?\n\s+if \(settled\) \{\r?\n\s+return\r?\n\s+\}\r?\n\s+settled = true\r?\n\s+release\(\)/
  )
  assert.match(mainSource, /logger\.info\('recording', '离屏录制已取消，未生成视频文件'\)/)
  assert.match(mainSource, /resolve\(\{ path: '', bytes: 0, cancelled: true \}\)/)
  assert.doesNotMatch(mainSource, /fail\(new Error\('录制已取消'\)\)/)
  assert.match(
    scenePlayerSource,
    /if \(result\.cancelled\) \{\r?\n\s+scenesStore\.setRecording\(\{ state: 'idle', cancelled: true, error: '' \}\)/
  )
})

test('offscreen recording fails fast when the capture process dies', () => {
  assert.match(
    mainSource,
    /window\.webContents\.on\('render-process-gone', \(_event, details\) => \{/
  )
  assert.match(mainSource, /离屏录制渲染进程异常退出（\$\{details\.reason\}）/)
  assert.match(mainSource, /window\.on\('unresponsive', \(\) => \{/)
  assert.match(mainSource, /离屏录制渲染进程无响应，已中止录制/)
})

test('recording failures surface through the built-in failure banner', () => {
  assert.match(scenePlayerSource, /failureStore\.reportFailure\(\{\r?\n\s+scope: 'recording',/)
  assert.match(scenePlayerSource, /message: `视频录制失败：\$\{detail\}`/)
  assert.match(scenePlayerSource, /failureStore\.registerRetry\('recording', async \(\) => \{/)
  assert.match(scenePlayerSource, /failureStore\.clearFailure\('recording'\)/)
  assert.match(scenePlayerSource, /failureStore\.clearFailure\('recording-quality'\)/)
  assert.match(scenePlayerSource, /failureStore\.reportDegrade\(\r?\n\s+`录制画面帧率偏低/)
  assert.match(scenePlayerSource, /raw\.replace\(\/\^Error invoking remote method/)
})

test('offscreen degradations reach the recording renderer as notices', () => {
  assert.match(mainSource, /ipcMain\.on\('recordings:offscreen-notice'/)
  assert.match(
    mainSource,
    /target\.send\('recordings:offscreen-notice', message\.trim\(\)\.slice\(0, 200\)\)/
  )
  assert.match(offscreenSource, /reportNotice\(`录制画面使用的地形/)
  assert.match(offscreenSource, /reportNotice\(`录制画面的底图/)
  assert.match(scenePlayerSource, /onOffscreenNotice\(notice => \{/)
})

test('the recording script carries the annotation styling', () => {
  assert.match(
    preloadSource,
    /color: string\r?\n\s+textColor: string\r?\n\s+fontFamily: string\r?\n\s+fontSize: number\r?\n\s+textFrame: boolean\r?\n\s+lineWidth: number/
  )
  assert.match(
    mainSource,
    /color: typeof entry\.color === 'string' \? entry\.color\.slice\(0, 32\) : '#1677ff'/
  )
  assert.match(mainSource, /lineWidth: normalizeNumber\(entry\.lineWidth, 1, 20, 3\)/)
  assert.match(
    scenePlayerSource,
    /positions: \[\{ longitude: marker\.longitude, latitude: marker\.latitude, height: 0 \}\],\r?\n\s+\.\.\.DEFAULT_DRAW_STYLE/
  )
  assert.match(scenePlayerSource, /positions: shape\.positions,\r?\n\s+\.\.\.DEFAULT_DRAW_STYLE/)
})

test('offscreen annotations reuse the in-app shape styling', () => {
  assert.match(offscreenSource, /from '\.\/lib\/shapeGraphics'/)
  assert.match(offscreenSource, /options\.point = pointGraphics\(color, annotationScale\)/)
  assert.match(offscreenSource, /options\.polygon = polygonGraphics\(color, hierarchy\)/)
  assert.match(
    offscreenSource,
    /const polyline = polylineOptions\(\r?\n\s+viewer,\r?\n\s+shape\.kind === 'polygon' \? ringOf\(cartesians\) : cartesians,\r?\n\s+shape\.lineWidth,\r?\n\s+color\r?\n\s+\)/
  )
  assert.match(offscreenSource, /if \(label\) \{\r?\n\s+options\.label = label/)
  assert.match(
    offscreenSource,
    /polyline\.positions = new Cesium\.ConstantProperty\(terrainSurfacePositions\(viewer, path\)\)/
  )
  assert.doesNotMatch(offscreenSource, /Cesium\.Color\.YELLOW/)
  assert.doesNotMatch(offscreenSource, /Cesium\.Color\.CYAN/)
})

test('offscreen capture renders without multisampling', () => {
  assert.match(
    offscreenSource,
    /contextOptions: \{ webgl: \{ preserveDrawingBuffer: false, antialias: false \} \}/
  )
  assert.match(offscreenSource, /viewer\.scene\.msaaSamples = 1/)
})

test('the offscreen recorder renders on demand and freezes overlays while static', () => {
  assert.match(offscreenSource, /requestRenderMode: true/)
  assert.match(offscreenSource, /maximumRenderTimeChange: Number\.POSITIVE_INFINITY/)
  assert.match(offscreenSource, /paused=\{overlaysPaused\}/)
  assert.match(
    offscreenSource,
    /const \[overlaysPaused, setOverlaysPaused\] = useState\(recordingOverlaysPaused\)/
  )
  assert.match(
    offscreenSource,
    /useThematicLayers\(cesiumViewer, \{ autoFocus: false, animationPaused: overlaysPaused \}\)/
  )
  assert.match(thematicLayersSource, /animationPaused\?: boolean/)
  assert.match(
    thematicLayersSource,
    /useVisibleAnimation\(coriolisEnabled && Boolean\(viewer\) && !animationPaused/
  )
  assert.match(offscreenSource, /applyRecordingOverlaysPaused\(true\)/)
  assert.match(offscreenSource, /applyRecordingOverlaysPaused\(false\)/)
  assert.match(offscreenSource, /function reportMotion\(/)
  assert.match(offscreenHtml, /#recording-overlays\.overlays-paused/)
  assert.match(offscreenHtml, /animation-play-state: paused !important/)
  assert.match(mainSource, /createOffscreenMotionTracker/)
  assert.match(mainSource, /payload\.phase === 'motion'/)
  assert.match(windSource, /paused\?: boolean/)
  assert.match(windSource, /const PAUSE_SETTLE_FRAMES = 2/)
  assert.match(windSource, /settleFramesRemaining <= 0/)
  assert.match(windSource, /syncAnimationRef\.current = syncAnimation/)
})

test('the visible mirror keeps the device pixel ratio during recording', () => {
  assert.doesNotMatch(scenePlayerSource, /RECORDING_MIRROR_RESOLUTION_SCALE/)
  assert.doesNotMatch(scenePlayerSource, /resolutionScale/)
  assert.match(
    scenePlayerSource,
    /useGlobeStore\.getState\(\)\.setRecordingMirrorActive\(true\)\r?\n\s+failureStore\.registerRetry\('recording'/
  )
  assert.match(
    scenePlayerSource,
    /saveOffscreenRecording\(script\)\.finally\(\(\) => \{\r?\n\s+useGlobeStore\.getState\(\)\.setRecordingMirrorActive\(false\)\r?\n\s+unsubscribeProgress\(\)/
  )
})

test('quitting tears down an active offscreen recording before the process exits', () => {
  assert.match(mainSource, /let teardownOffscreenRecording: \(\(\) => void\) \| null = null/)
  assert.match(
    mainSource,
    /app\.on\('will-quit', \(\) => \{\r?\n\s+try \{\r?\n\s+teardownOffscreenRecording\?\.\(\)/
  )
  assert.match(mainSource, /execFileSync\('taskkill', \['\/pid', String\(pid\), '\/T', '\/F'\]/)
  assert.match(mainSource, /rmSync\(directory, \{ recursive: true, force: true \}\)/)
})

test('closing the visible window cancels a running recording instead of orphaning it', () => {
  assert.match(mainSource, /win\.on\('close', \(\) => \{\r?\n\s+cancelOffscreenRecording\?\.\(\)/)
})

test('the offscreen self-test channel no longer rewrites the recording directory', () => {
  assert.doesNotMatch(mainSource, /offscreen-self-test/)
  assert.doesNotMatch(mainSource, /runOffscreenSelfTest/)
  assert.doesNotMatch(mainSource, /guearth-offscreen-test-/)
  assert.doesNotMatch(preloadSource, /offscreenSelfTest/)
})

test('a second launch focuses the running window instead of racing the recording directory', () => {
  assert.match(mainSource, /const hasSingleInstanceLock = app\.requestSingleInstanceLock\(\)/)
  assert.match(
    mainSource,
    /if \(!hasSingleInstanceLock\) \{\r?\n\s+console\.warn\('\[app\] 已有实例在运行，本次启动直接退出'\)\r?\n\s+app\.quit\(\)/
  )
  assert.match(
    mainSource,
    /app\.on\('second-instance', \(\) => \{\r?\n\s+const window = mainWindow/
  )
  assert.match(
    mainSource,
    /if \(window\.isMinimized\(\)\) \{\r?\n\s+window\.restore\(\)\r?\n\s+\}\r?\n\s+window\.focus\(\)/
  )
  assert.match(
    mainSource,
    /app\.whenReady\(\)\.then\(async \(\) => \{\r?\n\s+if \(!hasSingleInstanceLock\) \{\r?\n\s+return/
  )
})

test('the stale sweep never removes frame directories owned by a live process', () => {
  assert.match(mainSource, /const OFFSCREEN_OWNER_FILE = '\.owner'/)
  assert.match(
    mainSource,
    /async function offscreenFrameDirectoryActive\(\r?\n\s*directory: string,\r?\n\s*entryName: string\r?\n\s*\): Promise<boolean>/
  )
  assert.match(mainSource, /process\.kill\(owner, 0\)/)
  assert.match(
    mainSource,
    /if \(await offscreenFrameDirectoryActive\(directory, entry\.name\)\) \{\r?\n\s*return\r?\n\s*\}/
  )
  assert.match(
    mainSource,
    /writeFile\(join\(tempDir, OFFSCREEN_OWNER_FILE\), String\(process\.pid\), 'utf8'\)/
  )
  assert.doesNotMatch(mainSource, /map\(\(entry\) => rm\(join\(directory, entry\.name\)/)
})

test('a cancelled session removes a frame directory created after the cancel', () => {
  assert.match(
    mainSource,
    /const createdTempDir = await mkdtemp\(join\(directory, OFFSCREEN_TEMP_PREFIX\)\)/
  )
  assert.match(
    mainSource,
    /if \(settled\) \{\r?\n\s+void rm\(createdTempDir, \{ recursive: true, force: true \}\)\.catch\(\(\) => \{\}\)\r?\n\s+return\r?\n\s+\}/
  )
  assert.match(mainSource, /tempDir = createdTempDir/)
})

test('offscreen recording refuses a new session while another one is busy', () => {
  assert.match(
    mainSource,
    /function assertOffscreenRecordingIdle\(\): void \{\r?\n\s*if \(\r?\n\s*!offscreenRecordingWindow &&\r?\n\s*!cancelOffscreenRecording &&\r?\n\s*!teardownOffscreenRecording &&\r?\n\s*!offscreenRecordRequester\r?\n\s*\) \{\r?\n\s*return\r?\n\s*\}\r?\n\s*throw new Error\('已有离屏录制任务正在进行，请稍后再试'\)\r?\n\s*\}/
  )
  const probeBody = mainSource.slice(
    mainSource.indexOf("ipcMain.handle(\n    'recordings:offscreen-probe'"),
    mainSource.indexOf("ipcMain.handle(\n    'recordings:offscreen-encode'")
  )
  assert.match(probeBody, /assertOffscreenRecordingIdle\(\)/)
  const encodeBody = mainSource.slice(
    mainSource.indexOf("ipcMain.handle(\n    'recordings:offscreen-encode'"),
    mainSource.indexOf("ipcMain.on('recordings:offscreen-progress'")
  )
  assert.match(encodeBody, /assertOffscreenRecordingIdle\(\)/)
})

test('the offscreen requester is only cleared by the invocation that claimed it', () => {
  assert.match(
    mainSource,
    /const requester = event\.sender\r?\n\s+offscreenRecordRequester = requester\r?\n\s+try \{/
  )
  assert.match(
    mainSource,
    /return await encodeOffscreenRecording\(normalizeOffscreenRecordingScript\(script\)\)\r?\n\s+\} finally \{\r?\n\s+if \(offscreenRecordRequester === requester\) \{\r?\n\s+offscreenRecordRequester = null\r?\n\s+\}\r?\n\s+\}/
  )
  assert.doesNotMatch(mainSource, /finally \{\r?\n\s+offscreenRecordRequester = null/)
})

test('a failed or cancelled offscreen session clears its teardown hook', () => {
  assert.match(
    mainSource,
    /const release = \(\): void => \{\r?\n\s+if \(cancelOffscreenRecording === cancel\) \{\r?\n\s+cancelOffscreenRecording = null\r?\n\s+\}\r?\n\s+if \(teardownOffscreenRecording === teardown\) \{\r?\n\s+teardownOffscreenRecording = null\r?\n\s+\}\r?\n\s+stopOffscreenRecordingWindow\(\)/
  )
})
