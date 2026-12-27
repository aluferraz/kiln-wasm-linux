import { RxQueue, virtioDevice } from './.lowland/machine/index.ts'

const width = 320, height = 240
const frameSize = width * height * 2

// Packed Y0 Cb Y1 Cr, limited-range BT.601. Average the two adjacent
// pixels before computing chroma, preserving separate luminance samples.
export function packYUYV(rgba, output) {
  if (rgba.length !== frameSize * 2 || output.length !== frameSize) {
    throw RangeError('Camera expects a 320x240 frame')
  }
  for (let i = 0, j = 0; i < rgba.length; i += 8) {
    const r = rgba[i], g = rgba[i+1], b = rgba[i+2]
    const x = rgba[i+4], y = rgba[i+5], z = rgba[i+6]
    output[j++] = 16 + ((66*r + 129*g + 25*b + 128) >> 8)
    output[j++] = 128 + ((-38*(r+x) - 74*(g+y) + 112*(b+z) + 256) >> 9)
    output[j++] = 16 + ((66*x + 129*y + 25*z + 128) >> 8)
    output[j++] = 128 + ((112*(r+x) - 94*(g+y) - 18*(b+z) + 256) >> 9)
  }
}

// The guest can request frames but cannot start a MediaStream. Capture is
// explicit, scoped to this machine, and never requests an audio track.
export function cameraDevice({ onChange = () => {} } = {}) {
  const rx = new RxQueue()
  let generation = 0, active, pending = false, closed = false
  function unavailable() {
    while (rx.available) rx.deliver(() => 0)
  }
  function disable() {
    ++generation
    pending = false
    const old = active
    active = undefined
    if (old) {
      old.video.cancelVideoFrameCallback(old.callback)
      old.video.pause()
      old.video.srcObject = null
      old.stream.getTracks().forEach(track => track.stop())
      old.canvas.width = 0
      old.bytes.fill(0)
    }
    unavailable()
    if (old) onChange(false)
  }
  function close() {
    if (closed) return
    closed = true
    disable()
  }
  async function enable() {
    if (closed) throw Error('Camera device is closed')
    if (active || pending) return
    if (!navigator.mediaDevices?.getUserMedia || !HTMLVideoElement.prototype.requestVideoFrameCallback) {
      throw Error('Camera capture requires a secure context and video frame callbacks')
    }
    pending = true
    const id = ++generation
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 15, max: 30 } },
        audio: false,
      })
      if (generation !== id) return
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })
      if (!ctx) throw Error('Camera frame conversion unavailable')
      const bytes = new Uint8Array(frameSize)
      const track = stream.getVideoTracks()[0]
      const revoke = () => { if (generation === id) disable() }
      track.addEventListener('ended', revoke, { once: true })
      track.addEventListener('mute', revoke, { once: true })
      video.addEventListener('error', revoke, { once: true })
      const capture = { stream, video, canvas, bytes }
      active = capture
      await video.play()
      if (generation !== id) return
      if (track.readyState !== 'live' || track.muted) throw Error('Camera track unavailable')
      function frame() {
        if (generation !== id) return
        try {
          if (rx.available) {
            ctx.drawImage(video, 0, 0, width, height)
            packYUYV(ctx.getImageData(0, 0, width, height).data, bytes)
            rx.deliver(chain => {
              let n = 0
              for (const { array, writable } of chain) {
                if (!writable) return 0
                const part = bytes.subarray(n, n + array.byteLength)
                array.set(part)
                n += part.length
              }
              return n
            })
          }
          capture.callback = video.requestVideoFrameCallback(frame)
        } catch { revoke() }
      }
      capture.callback = video.requestVideoFrameCallback(frame)
      onChange(true)
    } catch (error) {
      if (generation === id) {
        disable()
        throw error
      }
    } finally {
      if (id === generation) pending = false
      if (stream && active?.stream !== stream) stream.getTracks().forEach(track => track.stop())
    }
  }
  const plugin = virtioDevice(({ signal }) => {
    signal.addEventListener('abort', () => { rx.close(); close() }, { once: true })
    return {
      id: 0x4b43, queues: 1,
      kick(index, queue, signal) {
        rx.post(queue, signal)
        if (!active) unavailable()
      },
    }
  })
  return { plugin, enable, disable, close, get enabled() { return !!active } }
}
