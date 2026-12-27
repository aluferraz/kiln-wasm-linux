import { virtioDevice } from './.lowland/machine/index.ts'

// Virtio sound 1.2, message-based PCM. Stream zero is playback and stream
// one is capture. The guest receives silence until the user enables capture.
const ok = 0x8000,
  bad = 0x8001,
  unsupported = 0x8002
const rates = [0, 8000, 11025, 16000, 22050, 32000, 44100, 48000]
function read(buffers, limit) {
  const inputs = buffers.filter((b) => !b.writable)
  const n = inputs.reduce((n, b) => n + b.array.length, 0)
  if (n > limit) return new Uint8Array()
  const result = new Uint8Array(n)
  let offset = 0
  for (const b of inputs) {
    result.set(b.array, offset)
    offset += b.array.length
  }
  return result
}
function reply(chain, bytes) {
  let offset = 0
  for (const b of chain) {
    if (!b.writable) continue
    const part = bytes.subarray(offset, offset + b.array.length)
    b.array.set(part)
    offset += part.length
  }
  chain.release(offset)
}

export function soundDevice() {
  let context,
    output = false,
    mic,
    source,
    capture,
    worklet,
    closed = false,
    epoch = 0
  const ring = new Float32Array(48000)
  let head = 0,
    tail = 0
  const streams = [0, 1].map((id) => ({
    id,
    running: false,
    pending: [],
    channels: 1,
    format: 4,
    rate: 8000,
    period: 0,
    until: 0,
  }))
  const stats = { played: 0, captured: 0, peak: 0 }
  const voices = new Set()

  async function start() {
    if (closed) throw Error('Sound device closed')
    context ??= new AudioContext({ latencyHint: 'interactive' })
    await context.resume()
  }
  async function enableAudio() {
    await start()
    output = true
  }
  function disableAudio() {
    output = false
    for (const voice of voices) voice.stop()
    voices.clear()
  }
  function disableMicrophone() {
    epoch++
    source?.disconnect()
    capture?.disconnect()
    if (capture) capture.port.onmessage = null
    mic?.getTracks().forEach((t) => t.stop())
    source = capture = mic = null
    head = tail = 0
    ring.fill(0)
  }
  async function enableMicrophone() {
    disableMicrophone()
    const token = epoch
    await start()
    if (token !== epoch) return
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    })
    if (token !== epoch) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    mic = stream
    try {
      worklet ??= context.audioWorklet.addModule(new URL('./io-mic.js', import.meta.url))
      await worklet
      if (token !== epoch) return
      source = context.createMediaStreamSource(stream)
      capture = new AudioWorkletNode(context, 'kiln-capture', { numberOfOutputs: 0 })
      capture.port.onmessage = ({ data }) => {
        if (token !== epoch || !streams[1].running) return
        for (const sample of data) ring[head++ % ring.length] = sample
        tail = Math.max(tail, head - ring.length)
      }
      source.connect(capture)
    } catch (e) {
      if (token === epoch) disableMicrophone()
      throw e
    }
  }
  function play(s, bytes, frames, delay) {
    if (!output || context?.state !== 'running') return
    const buffer = context.createBuffer(s.channels, frames, s.rate)
    const samples = new DataView(bytes.buffer, bytes.byteOffset)
    for (let c = 0; c < s.channels; c++) {
      const channel = buffer.getChannelData(c)
      for (let i = 0; i < frames; i++) {
        const j = i * s.channels + c
        const value = s.format === 4 ? (bytes[j] - 128) / 128 : samples.getInt16(j * 2, true) / 32768
        channel[i] = value
        stats.peak = Math.max(stats.peak, Math.abs(value))
      }
    }
    const node = context.createBufferSource()
    node.buffer = buffer
    node.connect(context.destination)
    voices.add(node)
    node.onended = () => {
      voices.delete(node)
      node.disconnect()
    }
    node.start(context.currentTime + delay / 1000)
    stats.played += frames
  }
  function record(s, out, frames) {
    const view = new DataView(out.buffer)
    for (let i = 0; i < frames; i++) {
      let x = 0
      if (mic && tail < head) {
        x = Math.max(-1, Math.min(1, ring[Math.floor(tail) % ring.length]))
        tail += context.sampleRate / s.rate
      }
      for (let c = 0; c < s.channels; c++) {
        const j = i * s.channels + c
        if (s.format === 4) out[j] = Math.min(255, 128 + 128 * x)
        else view.setInt16(j * 2, Math.round(32767 * x), true)
      }
    }
    stats.captured += frames
  }
  function finish(s, item, discard = false) {
    item.done()
    if (item.signal.aborted) return
    const bytes = s.id ? s.period : 0
    const result = new Uint8Array(bytes + 8)
    if (s.id && !discard) record(s, result, item.frames)
    new DataView(result.buffer).setUint32(bytes, ok, true)
    reply(item.chain, result)
  }
  function stop(s, discard) {
    s.running = false
    s.until = 0
    if (s.id) tail = head
    if (!s.id) {
      for (const node of voices) node.stop()
      voices.clear()
    }
    while (s.pending.length) {
      const item = s.pending.shift()
      clearTimeout(item.timer)
      if (!discard) finish(s, item, true)
      else item.done()
    }
  }
  function schedule(s) {
    if (!s.running) return
    for (const item of s.pending) {
      if (item.timer != null) continue
      const now = performance.now()
      const begin = Math.max(s.until, now)
      s.until = begin + (1000 * item.frames) / s.rate
      if (!s.id) play(s, item.samples, item.frames, begin - now)
      item.timer = setTimeout(() => {
        const i = s.pending.indexOf(item)
        if (i < 0) return
        s.pending.splice(i, 1)
        finish(s, item)
      }, s.until - now)
    }
  }
  function control(chain) {
    const request = read([...chain], 64)
    if (request.length < 8) {
      chain.release(0)
      return
    }
    const view = new DataView(request.buffer)
    const op = view.getUint32(0, true),
      id = view.getUint32(4, true)
    const s = streams[id]
    let status = ok
    if (!s) status = bad
    else if (op === 0x100 && request.length >= 16) {
      const count = view.getUint32(8, true)
      if (count && id + count <= streams.length && view.getUint32(12, true) === 32) {
        const result = new Uint8Array(4 + count * 32)
        const info = new DataView(result.buffer)
        info.setUint32(0, ok, true)
        for (let i = 0; i < count; i++) {
          const pos = i * 32 + 4
          info.setUint32(pos + 8, (1 << 4) | (1 << 5), true)
          info.setUint32(pos + 16, 0xfe, true)
          result.set([id + i, 1, 2], pos + 24)
        }
        reply(chain, result)
        return
      }
      status = bad
    } else if (op === 0x101 && request.length >= 24) {
      const period = view.getUint32(12, true)
      const channels = request[20],
        format = request[21],
        rate = rates[request[22]]
      if (
        s.pending.length ||
        s.running ||
        ![1, 2].includes(channels) ||
        ![4, 5].includes(format) ||
        !rate ||
        !period ||
        period > 65536 ||
        period % (channels * (format === 4 ? 1 : 2)) ||
        view.getUint32(16, true)
      )
        status = bad
      else Object.assign(s, { channels, format, rate, period })
    } else if (op === 0x102) stop(s, false)
    else if (op === 0x103 || op === 0x105) stop(s, false)
    else if (op === 0x104) {
      s.running = true
      schedule(s)
    } else status = unsupported
    reply(chain, new Uint8Array(Uint32Array.of(status).buffer))
  }
  function audio(s, chain, signal, waitUntil) {
    const buffers = [...chain]
    const payload = read(buffers, 65540)
    const bytes = buffers.reduce((n, b) => n + (b.writable ? b.array.length : 0), 0)
    if (
      !s.period ||
      payload.length !== 4 + (s.id ? 0 : s.period) ||
      bytes !== 8 + (s.id ? s.period : 0) ||
      new DataView(payload.buffer).getUint32(0, true) !== s.id ||
      s.pending.length >= 64
    ) {
      reply(chain, new Uint8Array(Uint32Array.of(bad, 0).buffer))
      return
    }
    const frames = s.period / s.channels / (s.format === 4 ? 1 : 2)
    // Delay completion until this period has elapsed. Retain the queue
    // only until the completion or its cancellation during a driver reset.
    if (signal !== s.signal) {
      s.signal = signal
      signal.addEventListener('abort', () => stop(s, true), { once: true })
    }
    const completion = Promise.withResolvers()
    waitUntil(completion.promise)
    s.pending.push({ chain, signal, samples: payload.subarray(4), frames, done: completion.resolve })
    schedule(s)
  }
  const device = virtioDevice(({ waitUntil }) => ({
    id: 25,
    queues: 4,
    config: new Uint8Array(Uint32Array.of(0, 2, 0, 0).buffer),
    kick(index, queue, signal) {
      if (index === 1) return // No unsolicited notifications.
      for (const chain of queue) {
        if (index === 0) control(chain)
        else audio(streams[index - 2], chain, signal, waitUntil)
      }
    },
    reset() {
      for (const s of streams) stop(s, true)
    },
    close,
  }))
  function close() {
    if (closed) return
    closed = true
    for (const s of streams) stop(s, true)
    disableMicrophone()
    disableAudio()
    context?.close().catch(() => {})
  }
  return { device, stats, enableAudio, disableAudio, enableMicrophone, disableMicrophone, close }
}
