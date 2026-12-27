import { describe, serveUSB } from './usb-protocol.js'

// Only connect() can open a USB chooser. Never reconnect by enumerating
// previously paired devices. The guest has no route to call this method.
export function usbBridge(vsock, { onChange = () => {} } = {}) {
  let closed = false, current, cleanup = Promise.resolve()
  function disconnect() {
    const link = current
    if (!link) return cleanup
    current = undefined
    link.closed = true
    link.ready?.reject(Error('USB disconnected'))
    link.stream?.close()
    navigator.usb?.removeEventListener('disconnect', detached)
    cleanup = (async () => {
      if (link.claimed) await link.device.releaseInterface(link.model.iface).catch(() => {})
      if (link.device?.opened) await link.device.close().catch(() => {})
    })()
    onChange(false)
    return cleanup
  }
  function detached(event) {
    if (event.device === current?.device) void disconnect()
  }
  async function connect() {
    if (closed || current) throw Error('USB bridge unavailable or busy')
    if (!navigator.usb || !navigator.userActivation?.isActive) throw Error('WebUSB requires a user gesture in a secure browser')
    const link = current = { configured: false }
    let timer
    try {
      const device = await navigator.usb.requestDevice({ filters: [{ classCode: 255 }] })
      await cleanup
      if (link.closed) return
      if (device.opened || device.configurations.length !== 1) throw Error('Select an unused, single-configuration device')
      describe(device) // Reject unsupported interfaces before opening or selecting a configuration.
      link.device = device
      navigator.usb.addEventListener('disconnect', detached)
      await device.open()
      if (link.closed) return
      if (!device.configuration) await device.selectConfiguration(device.configurations[0].configurationValue)
      link.model = describe(device)
      if (link.closed) return
      await device.claimInterface(link.model.iface)
      link.claimed = true
      if (link.closed) return
      link.stream = await vsock.connect(4285, { timeoutMs: 6000 })
      if (link.closed) return
      link.ready = Promise.withResolvers()
      timer = setTimeout(() => link.ready.reject(Error('USB enumeration timed out')), 15000)
      const ended = error => {
        link.ready.reject(error || Error('USB guest disconnected'))
        if (current === link) void disconnect()
      }
      serveUSB(link).then(() => ended(), ended)
      await link.ready.promise
      if (!link.closed) onChange(true)
    } catch (error) {
      if (current === link) await disconnect()
      throw error
    } finally {
      clearTimeout(timer)
      if (link.closed) {
        link.stream?.close()
        if (link.device?.opened) await link.device.close().catch(() => {})
      }
    }
  }
  vsock.virtio.closed.then(close, close)
  function close() { closed = true; return disconnect() }
  return { connect, disconnect, close, get connected() { return !!current?.configured } }
}
