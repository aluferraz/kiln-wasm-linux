// The virtual USB device has one configuration and one vendor-specific
// interface. Construct descriptors from the claimed WebUSB endpoints. Do not
// expose serial numbers, strings, sibling interfaces or device firmware APIs.
export function describe(device) {
  const config = device.configuration || device.configurations[0]
  if (device.configurations.length !== 1 || !config || config.interfaces.length !== 1 ||
      ![0, 255].includes(device.deviceClass)) throw Error('Select a single-interface USB device')
  const iface = config.interfaces[0]
  const alt = iface.alternate || iface.alternates[0]
  if (iface.alternates.length !== 1 || iface.interfaceNumber !== 0 || alt.alternateSetting !== 0 || alt.interfaceClass !== 255 ||
      !alt.endpoints.length || alt.endpoints.length > 30) {
    throw Error('Only a single vendor-specific interface is supported')
  }
  const endpoints = new Map()
  const length = 18 + 7 * alt.endpoints.length
  const descriptor = [
    9, 2, length, 0, 1, 1, 0, 0x80, 50,
    9, 4, 0, 0, alt.endpoints.length, 255, alt.interfaceSubclass, alt.interfaceProtocol, 0,
  ]
  for (const endpoint of alt.endpoints) {
    const { endpointNumber, direction, type, packetSize } = endpoint
    if (!['bulk', 'interrupt'].includes(type) || !Number.isInteger(endpointNumber) ||
        endpointNumber < 1 || endpointNumber > 15 || packetSize < 1 || packetSize > 64 ||
        !['in', 'out'].includes(direction)) throw Error('Expected full-speed bulk or interrupt USB endpoints')
    const address = endpointNumber | (direction === 'in' ? 128 : 0)
    if (endpoints.has(address)) throw Error('Duplicate endpoint')
    endpoints.set(address, endpoint)
    descriptor.push(7, 5, address, type === 'bulk' ? 2 : 3, packetSize, 0, type === 'bulk' ? 0 : 10)
  }
  const { vendorId, productId } = device
  const info = Uint8Array.of(
    18, 1, 0, 2, 0, 0, 0, 64, vendorId, vendorId >> 8, productId, productId >> 8,
    device.deviceVersionMinor << 4 | device.deviceVersionSubminor,
    device.deviceVersionMajor, 0, 0, 0, 1,
  )
  return { iface: iface.interfaceNumber, info, config: Uint8Array.from(descriptor), endpoints }
}

const ok = (data = new Uint8Array()) => ({ status: 0, data, length: data.length })
const stall = { status: -32, length: 0 }
function result(response, input, limit) {
  if (response.status !== 'ok') return stall
  if (input) {
    const { data } = response
    if (!data || data.byteLength > limit) return stall
    return ok(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  }
  if (!Number.isInteger(response.bytesWritten) || response.bytesWritten > limit ||
      response.bytesWritten < 0) return stall
  return { status: 0, length: response.bytesWritten }
}

async function control(link, setup, input, length, data) {
  const { device, model } = link
  const type = setup.getUint8(0), request = setup.getUint8(1)
  const value = setup.getUint16(2, true), index = setup.getUint16(4, true)
  if (setup.getUint16(6, true) !== length || !!(type & 128) !== input) return stall
  // Linux's host-controller driver handles SET_ADDRESS. The rest of
  // enumeration describes only this virtual interface, never the host bus.
  if (type === 0x80 && request === 6) {
    const bytes = value === 0x100 ? model.info : value === 0x200 ? model.config : null
    return bytes ? ok(bytes.subarray(0, length)) : stall
  }
  if (type === 0 && request === 9 && !length && value <= 1) {
    link.configured = !!value
    return ok()
  }
  if (type === 0x80 && request === 8 && length === 1) return ok(Uint8Array.of(+link.configured))
  if (type === 0x81 && request === 10 && !index && length === 1) return ok(Uint8Array.of(0))
  if (type === 1 && request === 11 && !index && !value && !length) return ok()
  if ([0x80,0x81,0x82].includes(type) && request === 0 && length === 2) return ok(Uint8Array.of(0,0))
  if (!link.configured) return stall
  if (type === 2 && request === 1 && !value && !length && model.endpoints.has(index)) {
    const ep = model.endpoints.get(index)
    await device.clearHalt(ep.direction, ep.endpointNumber)
    return ok()
  }
  // Device-specific UART commands only. Never expose arbitrary vendor,
  // flash/EEPROM, firmware, GPIO, bit-bang or configuration operations.
  const options = { requestType: 'vendor', recipient: 'device', request, value, index }
  let allowed = false
  if (device.vendorId === 0x0403 && device.productId === 0x6001) {
    // FT232R. Request zero is a UART reset / FIFO purge.
    allowed = type === 0xc0 && ((request === 5 && length === 2) || (request === 10 && length === 1)) ||
      type === 0x40 && !length && [0,1,2,3,4,6,7,9].includes(request) && (request !== 0 || value <= 2)
  } else if (device.vendorId === 0x10c4 && device.productId === 0xea60 && !index) {
    // CP210x UART. Only the part-number query is device-wide.
    if (type === 0xc0) allowed = request === 255 && value === 0x370b && [1,2].includes(length)
    else {
      options.recipient = 'interface'
      const reads = { 4:2, 8:1, 16:19, 20:16, 29:4 }
      const writes = { 0:0, 3:0, 5:0, 7:0, 18:0, 19:16, 21:0, 25:6, 30:4 }
      allowed = (type === 0xc1 && reads[request] === length) || (type === 0x41 && writes[request] === length)
    }
  } else if (device.vendorId === 0x1a86 && device.productId === 0x7523) {
    // CH340. Register pairs are restricted to modem status, baud, line
    // control, break and flow control.
    allowed = type === 0xc0 && !index && length === 2 &&
        (request === 0x5f && !value || request === 0x95 && [0x0706,0x1805].includes(value)) ||
      type === 0x40 && !length && (request === 0xa1 && !value && !index ||
        request === 0xa4 && !index ||
        request === 0x9a && [0x1312,0x2518,0x2727,0x1805].includes(value))
  }
  if (allowed) {
    if (input) return result(await device.controlTransferIn(options, length), true, length)
    const reply = await device.controlTransferOut(options, data)
    return length ? result(reply, false, length) : (reply.status === 'ok' ? ok() : stall)
  }
  return stall
}

export async function transfer(link, endpoint, input, length, setup, data) {
  if (endpoint === 0) return control(link, setup, input, length, data)
  const ep = link.model.endpoints.get(endpoint | (input ? 128 : 0))
  if (!link.configured || !ep) return stall
  return result(input
    ? await link.device.transferIn(endpoint, length)
    : await link.device.transferOut(endpoint, data), input, length)
}

// Linux USB/IP command headers use network byte order. The 8-byte USB
// setup packet at offset 40 retains USB little-endian field encoding.
function reply(command, id, { status, data, length = 0 }) {
  const bytes = new Uint8Array(48 + (data?.byteLength || 0))
  const view = new DataView(bytes.buffer)
  view.setUint32(0, command)
  view.setUint32(4, id)
  view.setInt32(20, status)
  view.setUint32(24, length)
  if (data) bytes.set(data, 48)
  return bytes
}

export async function serveUSB(link) {
  const { stream } = link
  const pending = new Map()
  async function submit(id, endpoint, input, length, setup, data) {
    const request = { cancelled: false }
    pending.set(id, request)
    try {
      const response = await transfer(link, endpoint, input, length, setup, data).catch(() => stall)
      if (request.cancelled || link.closed) return
      await stream.write(reply(3, id, response))
      if (link.configured) link.ready.resolve()
    } catch {
      stream.close()
    } finally {
      if (pending.get(id) === request) pending.delete(id)
    }
  }
  while (!link.closed) {
    const bytes = await stream.readExactly(48)
    if (link.closed || bytes.length !== 48) break
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    const command = header.getUint32(0), id = header.getUint32(4)
    if (header.getUint32(8) !== 65537) throw Error('Unexpected USB/IP device')
    if (command === 2) {
      const target = pending.get(header.getUint32(20))
      if (target) target.cancelled = true
      await stream.write(reply(4, id, { status: target ? -104 : 0 }))
      continue
    }
    const direction = header.getUint32(12), endpoint = header.getUint32(16)
    const length = header.getUint32(24)
    if (command !== 1 || direction > 1 || endpoint > 15 || length > 65536 ||
        header.getInt32(32) > 0 || pending.size >= 64 || pending.has(id)) {
      throw Error('Unsupported or oversized USB/IP transfer')
    }
    const data = direction || !length ? undefined : await stream.readExactly(length)
    if (link.closed || data && data.length !== length) break
    // Never let a blocked bulk IN stop the guest submitting OUT or UNLINK.
    void submit(id, endpoint, !!direction, length, new DataView(bytes.buffer, bytes.byteOffset + 40, 8), data)
  }
}
