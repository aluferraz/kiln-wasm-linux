// Web Bluetooth authorizes a GATT server, not the system Bluetooth adapter.
// The Linux side sees one LE-only virtual controller with a synthetic peer.
// No unselected nearby peripherals or real hardware addresses are exposed.
const standard = [
  0x180f, 0x180a, 0x180d, 0x181a, 0x1809, 0x1816, 0x1818, 0x181c, 0x1810, 0x1805, 0x1814, 0x1815,
]
const local = [1, 0, 0, 0, 0, 2],
  peer = [2, 0, 0, 0, 0, 2]
const le = (n) => [n & 255, (n >> 8) & 255]
const get = (v, i) => v[i] | (v[i + 1] << 8)
const matches = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const text = (value) => new TextEncoder().encode(value)
function uuid(value) {
  if (typeof value === 'number') return le(value)
  const hex = value.toLowerCase().replaceAll('-', '')
  if (/^0000[0-9a-f]{4}00001000800000805f9b34fb$/.test(hex)) return le(parseInt(hex.slice(4, 8), 16))
  if (!/^[0-9a-f]{32}$/.test(hex)) throw Error('Invalid GATT UUID')
  return hex
    .match(/../g)
    .map((b) => parseInt(b, 16))
    .reverse()
}
function viewBytes(view) {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}
async function attributes(server, name, services) {
  const records = [null]
  function add(type, details) {
    const handle = records.length
    records.push({ type: uuid(type), handle, ...details })
    return handle
  }
  function start(id) {
    return add(0x2800, { value: uuid(id) })
  }
  function characteristic(type, props, entry) {
    const handle = records.length + 1
    add(0x2803, { value: [props, ...le(handle), ...uuid(type)] })
    add(type, entry)
    if (props & 0x30) add(0x2902, { ccc: records[handle], value: [0, 0] })
  }
  const gap = start(0x1800)
  characteristic(0x2a00, 2, { value: text(name).slice(0, 248) })
  characteristic(0x2a01, 2, { value: [0, 0] })
  records[gap].end = records.length - 1
  const allowed = services.map(uuid)
  for (const service of await server.getPrimaryServices()) {
    if (!allowed.some((id) => matches(id, uuid(service.uuid)))) continue
    const chars = await service.getCharacteristics()
    const begin = start(service.uuid)
    for (const item of chars) {
      const p = item.properties
      const flags =
        (p.read ? 2 : 0) |
        (p.writeWithoutResponse ? 4 : 0) |
        (p.write ? 8 : 0) |
        (p.notify ? 16 : 0) |
        (p.indicate ? 32 : 0)
      characteristic(item.uuid, flags, { item })
    }
    records[begin].end = records.length - 1
    if (records.length > 2048) throw Error('Too many Bluetooth attributes')
  }
  return records
}

function att(records, send) {
  let mtu = 23,
    closed = false
  const subscriptions = new Map()
  async function read(entry) {
    if (entry.value) return entry.value
    if (!entry.item?.properties.read) throw Error('Not readable')
    return viewBytes(await entry.item.readValue())
  }
  async function subscribe(entry, value) {
    const { item, handle } = entry.ccc
    const flags = get(value, 0)
    if (
      value.length !== 2 ||
      flags > 2 ||
      (flags === 1 && !item.properties.notify) ||
      (flags === 2 && !item.properties.indicate)
    )
      return false
    if (subscriptions.has(item)) {
      item.removeEventListener('characteristicvaluechanged', subscriptions.get(item))
      subscriptions.delete(item)
      await item.stopNotifications()
    }
    if (closed) return false
    if (flags) {
      const handler = () =>
        !closed &&
        send([flags === 1 ? 27 : 29, ...le(handle), ...viewBytes(item.value).slice(0, mtu - 3)])
      await item.startNotifications()
      if (closed) {
        await item.stopNotifications()
        return false
      }
      subscriptions.set(item, handler)
      item.addEventListener('characteristicvaluechanged', handler)
    }
    entry.value = [flags, 0]
    return true
  }
  async function request(p) {
    const op = p[0],
      first = get(p, 1),
      last = get(p, 3)
    const fail = (code) => [1, op, ...le(first), code]
    if (closed || op === 30) return
    if (p.length > mtu) return fail(4)
    if (op === 2) {
      mtu = Math.min(247, Math.max(23, first))
      return [3, ...le(247)]
    }
    if (!first || first >= records.length) return fail(op === 10 || op === 12 ? 1 : 10)
    const entry = records[first]
    try {
      if ([4, 6, 8, 16].includes(op)) {
        if (first > last) return fail(1)
        const type = p.slice(5)
        let len = 0
        const result = [op + 1]
        for (let i = first; i <= last && i < records.length; i++) {
          const e = records[i]
          let row
          if (op === 4) row = [...le(i), ...e.type]
          else if (op === 6) {
            if (!matches(e.type, type.slice(0, 2)) || !e.value || !matches(e.value, type.slice(2)))
              continue
            row = [...le(i), ...le(e.end || i)]
          } else {
            if (!matches(e.type, type)) continue
            if (op === 16 && !e.end) return fail(16)
            if (closed) return
            const v = await read(e)
            row = [...le(i), ...(op === 16 ? le(e.end) : []), ...v.slice(0, mtu - 4)]
          }
          if (!len) {
            len = row.length
            if (op !== 6) result.push(op === 4 ? (len === 4 ? 1 : 2) : len)
          }
          if (row.length !== len || result.length + len > mtu) break
          result.push(...row)
        }
        return len ? result : fail(10)
      }
      if (op === 10 || op === 12) {
        const data = await read(entry)
        const offset = op === 12 ? last : 0
        if (offset > data.length) return fail(7)
        return [op + 1, ...data.slice(offset, offset + mtu - 1)]
      }
      if (op === 18 || op === 82) {
        const value = p.slice(3)
        if (entry.ccc) {
          if (!(await subscribe(entry, value))) return fail(13)
        } else if (op === 18 && entry.item?.properties.write)
          await entry.item.writeValueWithResponse(value)
        else if (op === 82 && entry.item?.properties.writeWithoutResponse)
          await entry.item.writeValueWithoutResponse(value)
        else return fail(3)
        return [19]
      }
      return fail(6)
    } catch {
      return fail(op === 10 || op === 12 ? 2 : 14)
    }
  }
  function close() {
    closed = true
    for (const entry of records) if (entry?.ccc) entry.value = [0, 0]
    for (const [item, handler] of subscriptions) {
      item.removeEventListener('characteristicvaluechanged', handler)
      item.stopNotifications().catch(() => {})
    }
    subscriptions.clear()
  }
  return { request, close }
}

export function listenBLE(device, { requestDevice, onChange, trace } = {}) {
  let stream,
    selected,
    link,
    scanning = false,
    closed = false,
    epoch = 0
  async function send(packet) {
    if (!stream) return
    const bytes = Uint8Array.of(...le(packet.length), ...packet)
    await stream.write(bytes)
  }
  const event = (code, ...payload) => send([4, code, payload.length, ...payload])
  const acl = (p) => send([2, 1, 32, ...le(p.length + 4), ...le(p.length), 4, 0, ...p])
  const complete = (opcode, ...values) => event(14, 1, ...le(opcode), 0, ...values)
  const status = (opcode, code = 0) => event(15, code, 1, ...le(opcode))
  function advertise() {
    if (!selected || !scanning || link) return
    const name = text(selected.name).slice(0, 26)
    const data = [2, 1, 6, name.length + 1, 9, ...name]
    return event(62, 2, 1, 0, 0, ...peer, data.length, ...data, 0xc4)
  }
  function drop(reason = 19) {
    if (!link) return
    link.close()
    link = null
    return event(5, 0, 1, 0, reason)
  }
  function disconnect() {
    epoch++
    void drop()?.catch(() => {})
    if (!selected) return
    const { device, ended } = selected
    selected = null
    device.removeEventListener('gattserverdisconnected', ended)
    device.gatt.disconnect()
    onChange?.(false)
  }
  async function connect({ services = standard } = {}) {
    if (closed) throw Error('Bluetooth stopped')
    if (!requestDevice && !navigator.bluetooth) throw Error('Web Bluetooth is unavailable')
    disconnect()
    const token = epoch
    services = services.map((id) =>
      typeof id === 'string' && /^([a-z_]+)$/.test(id) ? BluetoothUUID.getService(id) : id,
    )
    const options = { acceptAllDevices: true, optionalServices: services }
    const chosen = await (requestDevice
      ? requestDevice(options)
      : navigator.bluetooth.requestDevice(options))
    if (token !== epoch) throw Error('Bluetooth selection cancelled')
    const server = await chosen.gatt.connect()
    try {
      const name = chosen.name || 'BLE device'
      const records = await attributes(server, name, services)
      if (token !== epoch || !server.connected) throw Error('Bluetooth disconnected')
      const ended = () => {
        if (selected?.device === chosen) disconnect()
      }
      selected = { device: chosen, name, records, ended }
      chosen.addEventListener('gattserverdisconnected', ended)
      onChange?.(true, name)
      await advertise()
      if (token !== epoch) throw Error('Bluetooth disconnected')
      return name
    } catch (e) {
      if (selected?.device === chosen && token === epoch) disconnect()
      else server.disconnect()
      throw e
    }
  }
  async function command(op, p) {
    trace?.('command', op, p)
    switch (op) {
      case 0x0c03:
        scanning = false
        link?.close()
        link = null
        return complete(op)
      case 0x1001:
        return complete(op, 6, 1, 0, 6, 0xff, 0xff, 1, 0)
      case 0x1002: {
        const mask = new Uint8Array(64)
        mask[25] = 0xb7
        mask[26] = 0x7f
        mask[27] = 0x24
        mask[28] = 0x08
        return complete(op, ...mask)
      }
      case 0x1003:
        return complete(op, 0, 0, 0, 0, 0x60, 0, 0, 0)
      case 0x1005:
        return complete(op, 0, 0, 0, 0, 0, 0, 0)
      case 0x1009:
        return complete(op, ...local)
      case 0x2002:
        return complete(op, 251, 0, 8)
      case 0x2003:
        return complete(op, 0, 0, 0, 0, 0, 0, 0, 0)
      case 0x2007:
        return complete(op, 0)
      case 0x200f:
        return complete(op, 1)
      case 0x201c:
        return complete(op, 0xff, 0x07, 0, 0, 0, 0, 0, 0)
      case 0x200c:
        scanning = !!p[0]
        await complete(op)
        return advertise()
      case 0x200d:
        if (!selected || link || (!p[4] && !matches(p.slice(6, 12), peer))) return status(op, 2)
        scanning = false
        const device = selected
        await status(op)
        if (!device || device !== selected)
          return event(62, 1, 2, 0, 0, 0, 0, ...peer, 0, 0, 0, 0, 0, 0, 0)
        link = att(device.records, (p) => {
          if (link && device === selected) void acl(p).catch(() => {})
        })
        return event(62, 1, 0, 1, 0, 0, 0, ...peer, 24, 0, 0, 0, 200, 0, 0)
      case 0x2016:
        await status(op)
        return event(62, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0)
      case 0x2013:
        await status(op)
        return event(62, 3, 0, 1, 0, 24, 0, 0, 0, 200, 0)
      case 0x041d:
        await status(op)
        return event(12, 0, 1, 0, 6, 0xff, 0xff, 1, 0)
      case 0x0406:
        await status(op, link ? 0 : 2)
        return drop()
      case 0x0c01:
      case 0x0c63:
      case 0x2001:
      case 0x2005:
      case 0x200b:
      case 0x200e:
      case 0x2010:
      case 0x2011:
      case 0x2012:
        return complete(op)
      default:
        return event(14, 1, ...le(op), 1)
    }
  }
  async function packet(p) {
    if (p[0] === 1 && p.length === 4 + p[3]) return command(get(p, 1), p.slice(4))
    if (p[0] !== 2 || p.length < 5) return
    await event(19, 1, 1, 0, 1, 0)
    if (
      !link ||
      p.length < 10 ||
      (get(p, 1) & 4095) !== 1 ||
      get(p, 3) !== p.length - 5 ||
      get(p, 7) !== 4 ||
      get(p, 5) !== p.length - 9 ||
      p.length > 256
    )
      return
    const original = link
    trace?.('att', p[9], p.slice(9))
    const result = await link.request(p.slice(9))
    if (link === original && result && p[9] !== 82) await acl(result)
  }
  // VHCI owns one H4 stream for the VM lifetime. No guest command can
  // initiate a permission prompt or select a different browser peripheral.
  const listener = device.listen(4284, async (client) => {
    if (stream || closed) return client.close()
    stream = client
    try {
      for (;;) {
        const header = await client.readExactly(2)
        if (header.length !== 2) return
        const n = get(header, 0)
        if (!n || n > 4096) return
        const data = await client.readExactly(n)
        if (data.length !== n) return
        await packet(data)
      }
    } finally {
      stream = null
      link?.close()
      link = null
      scanning = false
    }
  })
  return {
    connect,
    disconnect,
    get connected() {
      return !!selected
    },
    close() {
      closed = true
      disconnect()
      listener.close()
      stream?.close()
    },
  }
}
