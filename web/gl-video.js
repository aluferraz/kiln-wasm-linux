// One persistent decoder per VA context. Packets contain a complete VP8
// or VP9 frame, including its uncompressed header. Keep reference frames
// inside WebCodecs so dependent frames can follow a keyframe.
const maxPacket = 4 * 1024 * 1024
async function copyI420(frame, w, h) {
  if (frame.visibleRect.width !== w || frame.visibleRect.height !== h)
    throw Error('Unexpected frame dimensions')
  const luma = w * h
  const pixels = new Uint8Array((luma * 3) / 2)
  if (frame.format === 'I420') {
    await frame.copyTo(pixels, {
      layout: [
        { offset: 0, stride: w },
        { offset: luma, stride: w / 2 },
        { offset: luma + luma / 4, stride: w / 2 },
      ],
    })
  } else if (frame.format === 'NV12') {
    const data = new Uint8Array(pixels.length)
    await frame.copyTo(data, {
      layout: [
        { offset: 0, stride: w },
        { offset: luma, stride: w },
      ],
    })
    pixels.set(data.subarray(0, luma))
    for (let i = 0; i < luma / 4; i++) {
      pixels[luma + i] = data[luma + 2 * i]
      pixels[luma + luma / 4 + i] = data[luma + 2 * i + 1]
    }
  } else throw Error('Expected an 8-bit 4:2:0 decoder')
  return pixels
}

export function listenVideo(device) {
  const active = new Set()
  const listener = device.listen(4283, async (stream) => {
    if (active.size >= 4) return stream.close()
    active.add(stream)
    let decoder, frameRequest, timeout
    try {
      const setup = await stream.readExactly(12)
      if (setup.length !== 12) return
      const [format, width, height] = new Uint32Array(setup.buffer, setup.byteOffset)
      if (
        ![8, 9].includes(format) ||
        !width ||
        !height ||
        width % 2 ||
        height % 2 ||
        width > 1920 ||
        height > 1080
      )
        throw Error('Invalid decoder setup')
      const config = {
        codec: format === 8 ? 'vp8' : 'vp09.00.10.08',
        codedWidth: width,
        codedHeight: height,
        optimizeForLatency: true,
      }
      if (!(await VideoDecoder.isConfigSupported(config)).supported) throw Error('Unsupported codec')
      decoder = new VideoDecoder({
        output(frame) {
          if (frameRequest && frame.timestamp === frameRequest.timestamp) frameRequest.resolve(frame)
          else frame.close()
        },
        error(e) {
          frameRequest?.reject(e)
        },
      })
      decoder.configure(config)
      await stream.write(new Uint8Array(4))
      let timestamp = 0
      for (;;) {
        const header = await stream.readExactly(8)
        if (header.length !== 8) return
        const [size, key] = new Uint32Array(header.buffer, header.byteOffset)
        if (!size || size > maxPacket) throw Error('Invalid compressed packet')
        const data = await stream.readExactly(size)
        if (data.length !== size) return
        const chunk = new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data })
        frameRequest = { ...Promise.withResolvers(), timestamp }
        timestamp += 33333
        decoder.decode(chunk)
        timeout = setTimeout(() => frameRequest.reject(Error('Frame timeout')), 5000)
        const frame = await frameRequest.promise
        clearTimeout(timeout)
        frameRequest = null
        try {
          const decoded = await copyI420(frame, width, height)
          const response = new Uint8Array(4 + decoded.byteLength)
          response.set(decoded, 4)
          await stream.write(response)
        } finally {
          frame.close()
        }
      }
    } catch (e) {
      console.warn('WebCodecs decoder:', String(e.message).slice(0, 160))
      await stream.write(Uint8Array.of(1, 0, 0, 0)).catch(() => {})
    } finally {
      clearTimeout(timeout)
      if (decoder && decoder.state !== 'closed') decoder.close()
      active.delete(stream)
    }
  })
  return {
    close() {
      listener.close()
      for (const stream of active) stream.close()
    },
  }
}
