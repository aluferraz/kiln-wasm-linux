import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

// Drive Chromium's synthetic microphone with a repeating PCM test signal.
// No physical input device is opened by this suite.
const dir = mkdtempSync(join(tmpdir(), 'kiln-io-'))
const wav = join(dir, 'input.wav')
const signal = Buffer.alloc(44 + 48000 * 2)
signal.write('RIFF')
signal.writeUInt32LE(signal.length - 8, 4)
signal.write('WAVEfmt ', 8)
signal.writeUInt32LE(16, 16)
signal.writeUInt16LE(1, 20)
signal.writeUInt16LE(1, 22)
signal.writeUInt32LE(48000, 24)
signal.writeUInt32LE(96000, 28)
signal.writeUInt16LE(2, 32)
signal.writeUInt16LE(16, 34)
signal.write('data', 36)
signal.writeUInt32LE(96000, 40)
for (let i = 0; i < 48000; i++)
  signal.writeInt16LE(Math.round(16000 * Math.sin((i * Math.PI) / 60)), 44 + 2 * i)
writeFileSync(wav, signal)
const server = await createServer({ root: import.meta.dirname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
try {
  browser = await chromium.launch({
    ...(existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {}),
    args: [
      '--use-file-for-fake-audio-capture=' + wav,
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })
  const page = await browser.newPage({ hasTouch: true })
  page.on('console', (msg) => console.log(msg.text().slice(-1000)))
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await page.route('**/io-test.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><canvas width=800 height=600></canvas>',
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }),
  )
  await page.goto(server.resolvedUrls.local[0] + 'io-test.html')
  const result = await page.evaluate(async () => {
    const { createKernel } = await import('/kernel.js')
    const { consoleDevice } = await import('/.lowland/machine/index.ts')
    const { browserIO } = await import('/io.js')
    // Simulate a selected Web Serial port with independent input/output.
    let receive
    window.serialOutput = ''
    const port = {
      async open(options) {
        if (options.baudRate !== 115200) throw Error('Wrong baud rate')
      },
      async close() {
        window.disconnected = true
      },
      readable: new ReadableStream({
        start(c) {
          receive = c
        },
      }),
      writable: new WritableStream({
        write(b) {
          window.serialOutput += new TextDecoder().decode(b)
        },
      }),
    }
    window.io = browserIO({ target: document.querySelector('canvas'), requestPort: async () => port })
    const decoder = new TextDecoder()
    window.text = ''
    window.vm = await createKernel({
      plugins: [...Array.from({ length: 8 }, () => consoleDevice(null, null)), ...io.plugins],
      onOutput: (b) => {
        window.text += decoder.decode(b)
      },
    }).catch((e) => {
      console.log(text)
      throw e
    })
    await io.enableAudio()
    window.run = async (cmd) => {
      window.text = ''
      await vm.write(cmd + '; echo DONE=$?\n')
      for (let i = 0; i < 120 && !/DONE=\d+/.test(text); i++) await new Promise((r) => setTimeout(r, 50))
      if (!text.includes('DONE=0')) throw Error(text)
      return text
    }
    const devices = await run('ls /dev/snd /dev/dsp /dev/input; cat /proc/asound/cards')
    await io.connectSerial()
    await run('exec 7<>/dev/hvc9; stty raw -echo <&7; printf outbound >&7')
    setTimeout(() => receive.enqueue(new TextEncoder().encode('inbound\n')), 100)
    const received = await run('dd bs=8 count=1 <&7; exec 7>&-')
    await io.disconnectSerial()
    // Capture the synthetic microphone via Linux OSS emulation and send
    // it back through ALSA to Web Audio. A muted stream must be U8 silence.
    await io.enableMicrophone()
    const captured = await run(
      'dd if=/dev/dsp of=/tmp/audio bs=1024 count=4 && cat /tmp/audio > /dev/dsp',
    )
    io.disableMicrophone()
    const muted = await run('dd if=/dev/dsp bs=1024 count=1 2>/dev/null | od -An -tx1')
    return { devices, received, serialOutput, disconnected, captured, muted, stats: io.stats }
  })
  assert.match(result.devices, /pcmC0D0c/)
  assert.match(result.devices, /pcmC0D0p/)
  assert.match(result.devices, /virtio-snd/)
  assert.equal(result.serialOutput, 'outbound')
  assert.match(result.received, /inbound/)
  assert.equal(result.disconnected, true)
  assert.match(result.captured, /4096 bytes/)
  assert.match(result.muted, / (80 ){15}80\s+\*\s+DONE=0/)
  assert.ok(result.stats.peak > 0.2 && result.stats.peak < 0.9, JSON.stringify(result.stats))
  assert.ok(result.stats.played >= 4096 && result.stats.captured >= 5120)
  console.log('HVC duplex, simulated microphone, ALSA playback and mute passed', result.stats)
  await page.locator('canvas').focus()
  await page.mouse.move(130, 140)
  const actions = [
    [() => page.keyboard.press('a'), /01 00 1e 00 01 00 00 00/],
    [() => page.mouse.click(130, 140), /01 00 10 01 01 00 00 00/],
    [() => page.touchscreen.tap(240, 260), /01 00 4a 01 01 00 00 00/],
  ]
  for (const [id, [action, pattern]] of actions.entries()) {
    await page.evaluate(async (id) => {
      text = ''
      await vm.write(
        'dd if=/dev/input/event' + id + ' bs=128 count=1 2>/dev/null | od -An -tx1; echo EVENT=$?\n',
      )
    }, id)
    await page.waitForTimeout(200)
    await action()
    await page.waitForFunction(() => /EVENT=\d+/.test(text), null, { timeout: 3000 })
    const packet = await page.evaluate(() => text)
    assert.match(packet, pattern)
    assert.match(packet, /00 00 00 00 00 00 00 00/) // SYN_REPORT
    if (id === 2) {
      assert.match(packet, /03 00 39 00 01 00 00 00/) // tracking ID
      assert.match(packet, /03 00 35 00 3d 4a 00 00/) // absolute X
      assert.match(packet, /03 00 36 00 85 6b 00 00/) // absolute Y
    }
  }
  await page.evaluate(async () => {
    io.close()
    await vm.stop()
  })
  assert.deepEqual(pageErrors, [])
  console.log('Linux evdev keyboard, mouse and touch records passed')
} finally {
  await browser?.close()
  await server.close()
  rmSync(dir, { recursive: true, force: true })
}
