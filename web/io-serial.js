import { RxQueue, virtioDevice } from './.lowland/machine/index.ts'

// A separate Linux HVC tty. Unlike a boot console, a serial endpoint must
// receive even if the application has never transmitted. The browser port
// stays closed until a user explicitly chooses it. No data is replayed.
export function serialDevice({ requestPort, onSerialChange } = {}) {
  const rx = new RxQueue()
  let connection,
    closed = false,
    selecting = false,
    epoch = 0,
    closing = Promise.resolve()

  async function receive(link) {
    const { reader, cancelled } = link
    while (connection === link) {
      const { done, value } = await reader.read()
      if (done) return
      let offset = 0
      while (offset < value.length && connection === link) {
        if (!rx.available) await Promise.race([rx.ready(), cancelled.promise])
        if (connection !== link || rx.closed) return
        rx.deliver((chain) => {
          const start = offset
          for (const { writable, array } of chain) {
            if (!writable) continue
            const part = value.subarray(offset, offset + array.length)
            array.set(part)
            offset += part.length
          }
          return offset - start
        })
      }
    }
  }
  function disconnectSerial() {
    epoch++
    if (!connection) return closing
    const { reader, writer, port, cancelled } = connection
    connection = null
    cancelled.resolve()
    closing = (async () => {
      await Promise.allSettled([reader.cancel(), writer.abort()])
      reader.releaseLock()
      writer.releaseLock()
      await port.close().catch(() => {})
    })()
    onSerialChange?.(false)
    return closing
  }
  async function connectSerial({ baudRate = 115200 } = {}) {
    if (closed || selecting || connection) throw Error('Serial port unavailable or busy')
    if (!requestPort && !navigator.serial) throw Error('Web Serial is unavailable in this browser')
    if (!Number.isInteger(baudRate) || baudRate < 1 || baudRate > 4000000)
      throw RangeError('Invalid baud rate')
    selecting = true
    const token = ++epoch
    try {
      const port = await (requestPort ? requestPort() : navigator.serial.requestPort())
      await closing
      if (token !== epoch) return
      await port.open({ baudRate })
      if (token !== epoch) {
        await port.close()
        return
      }
      if (!port.readable || !port.writable) {
        await port.close()
        throw Error('Serial port is not duplex')
      }
      const link = {
        reader: port.readable.getReader(),
        writer: port.writable.getWriter(),
        port,
        cancelled: Promise.withResolvers(),
      }
      connection = link
      onSerialChange?.(true)
      const ended = () => {
        if (connection === link) void disconnectSerial()
      }
      receive(link).then(ended, ended)
    } finally {
      selecting = false
    }
  }
  async function transmit(queue, signal) {
    for (const chain of queue) {
      let n = 0
      const link = connection
      for (const { array, writable } of chain) {
        if (writable) continue
        if (link && link === connection) {
          try {
            const written = link.writer.write(array.slice())
            await Promise.race([written, link.cancelled.promise])
          } catch {
            if (connection === link) void disconnectSerial()
          }
          if (signal.aborted) return
        }
        n += array.length
      }
      chain.release(n)
    }
  }
  function close() {
    closed = true
    rx.close()
    return disconnectSerial()
  }
  const device = virtioDevice(({ signal }) => {
    signal.addEventListener('abort', close, { once: true })
    return {
      id: 3,
      queues: 2,
      features: 1n,
      config: new Uint8Array(Uint16Array.of(80, 24).buffer),
      kick(index, queue, signal) {
        if (index === 0) rx.post(queue, signal)
        else return transmit(queue, signal)
      },
      close,
    }
  })
  return {
    device,
    connectSerial,
    disconnectSerial,
    get connected() {
      return !!connection
    },
    close,
  }
}
