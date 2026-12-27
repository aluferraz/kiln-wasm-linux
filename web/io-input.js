import { RxQueue, virtioDevice } from './.lowland/machine/index.ts'

// Linux input-event-codes.h, indexed by physical DOM keyboard position.
const keys = {
  Escape: 1,
  Minus: 12,
  Equal: 13,
  Backspace: 14,
  Tab: 15,
  BracketLeft: 26,
  BracketRight: 27,
  Enter: 28,
  ControlLeft: 29,
  Semicolon: 39,
  Quote: 40,
  Backquote: 41,
  ShiftLeft: 42,
  Backslash: 43,
  Comma: 51,
  Period: 52,
  Slash: 53,
  ShiftRight: 54,
  NumpadMultiply: 55,
  AltLeft: 56,
  Space: 57,
  CapsLock: 58,
  NumLock: 69,
  ScrollLock: 70,
  NumpadSubtract: 74,
  NumpadAdd: 78,
  Numpad0: 82,
  NumpadDecimal: 83,
  IntlBackslash: 86,
  F11: 87,
  F12: 88,
  NumpadEnter: 96,
  ControlRight: 97,
  NumpadDivide: 98,
  PrintScreen: 99,
  AltRight: 100,
  Home: 102,
  ArrowUp: 103,
  PageUp: 104,
  ArrowLeft: 105,
  ArrowRight: 106,
  End: 107,
  ArrowDown: 108,
  PageDown: 109,
  Insert: 110,
  Delete: 111,
  AudioVolumeMute: 113,
  AudioVolumeDown: 114,
  AudioVolumeUp: 115,
  Pause: 119,
  MetaLeft: 125,
  MetaRight: 126,
  ContextMenu: 127,
}
for (const [row, start] of [
  ['QWERTYUIOP', 16],
  ['ASDFGHJKL', 30],
  ['ZXCVBNM', 44],
]) {
  for (const [i, ch] of [...row].entries()) keys['Key' + ch] = start + i
}
for (let i = 0; i < 10; i++) {
  keys['Digit' + ((i + 1) % 10)] = i + 2
  keys['F' + (i + 1)] = 59 + i
}
for (let i = 0; i < 9; i++) keys['Numpad' + (i + 1)] = 79 - 4 * Math.floor(i / 3) + (i % 3)
const buttons = [272, 274, 273, 275, 276]
const touchKey = 330
const absoluteMax = 65535
function bitmap(values) {
  const mask = new Uint8Array((Math.max(...values) >> 3) + 1)
  for (const code of values) mask[code >> 3] |= 1 << (code & 7)
  return mask
}

// The first 136 bytes are virtio_input_config. The Wasm transport serves
// synchronous selector reads from compact records appended to that window.
function capabilities(name, id, records) {
  const config = new Uint8Array(256)
  let offset = 136
  for (const [select, subsel, data] of [
    [1, 0, new TextEncoder().encode(name)],
    ...(id ? [[3, 0, new Uint8Array(Uint16Array.of(6, 0x1af4, id, 1).buffer)]] : []),
    ...records,
  ]) {
    config.set([select, subsel, data.length], offset)
    config.set(data, offset + 3)
    offset += 3 + data.length
  }
  return config
}

function input(config) {
  const rx = new RxQueue()
  let queued = []
  function flush() {
    while (queued.length && rx.available >= queued[0].length) {
      const packet = queued.shift()
      for (const [type, code, value] of packet) {
        rx.deliver((chain) => {
          const event = new Uint8Array(8)
          const view = new DataView(event.buffer)
          view.setUint16(0, type, true)
          view.setUint16(2, code, true)
          view.setInt32(4, value, true)
          let written = 0
          for (const { array, writable } of chain) {
            if (!writable) continue
            const part = event.subarray(written, written + array.length)
            array.set(part)
            written += part.length
          }
          return written
        })
      }
    }
  }
  const device = virtioDevice(() => ({
    id: 18,
    queues: 2,
    config,
    kick(index, queue, signal) {
      if (index === 0) {
        rx.post(queue, signal)
        flush()
      } else for (const chain of queue) chain.release(0)
    },
    reset() {
      queued = []
    },
    close() {
      rx.close()
      queued = []
    },
  }))
  function send(...events) {
    if (!events.length || rx.closed) return
    if (queued.length >= 128) queued.shift()
    queued.push([...events, [0, 0, 0]])
    flush()
  }
  return { device, send }
}

export function inputDevices(target) {
  const keyboard = input(
    capabilities('Kiln Keyboard', 1, [
      [17, 1, bitmap(Object.values(keys))],
      [17, 20, bitmap([0, 1])],
    ]),
  )
  const mouse = input(
    capabilities('Kiln Mouse', 2, [
      [17, 1, bitmap(buttons)],
      [17, 2, bitmap([0, 1, 6, 8])],
    ]),
  )
  // ABS_MT_SLOT, POSITION_X, POSITION_Y, TRACKING_ID. The selector
  // response is zero-padded, so trailing zero bytes can be omitted.
  const range = [0, 0, 0, 0, 255, 255]
  const touch = input(
    capabilities('Touch', 0, [
      [16, 0, bitmap([1])],
      [17, 1, bitmap([touchKey])],
      [17, 3, bitmap([0, 1, 47, 53, 54, 57])],
      [18, 0, range],
      [18, 1, range],
      [18, 47, [0, 0, 0, 0, 9]],
      [18, 53, range],
      [18, 54, range],
      [18, 57, [0, 0, 0, 0, 255]],
    ]),
  )
  const controller = new AbortController()
  const pressed = new Set(),
    held = new Set()
  const contacts = new Map()
  const slots = new Set()
  let serial = 0
  const listen = (name, fn) =>
    target?.addEventListener(name, fn, { signal: controller.signal, passive: false })
  const previousTabIndex = target?.getAttribute('tabindex')
  const previousAction = target?.style.touchAction
  if (target) {
    target.tabIndex = 0
    target.style.touchAction = 'none'
  }
  function release() {
    for (const key of pressed) keyboard.send([1, key, 0])
    for (const button of held) mouse.send([1, button, 0])
    const changes = []
    for (const slot of slots) changes.push([3, 47, slot], [3, 57, -1])
    if (changes.length) touch.send([1, touchKey, 0], ...changes)
    pressed.clear()
    held.clear()
    contacts.clear()
    slots.clear()
  }
  listen('blur', release)
  listen('keydown', (e) => {
    const code = keys[e.code]
    if (!code) return
    e.preventDefault()
    if (!pressed.has(code)) {
      pressed.add(code)
      keyboard.send([1, code, 1])
    }
  })
  listen('keyup', (e) => {
    const code = keys[e.code]
    if (!pressed.delete(code)) return
    e.preventDefault()
    keyboard.send([1, code, 0])
  })
  function coords(e) {
    const r = target.getBoundingClientRect()
    const axis = (f) => Math.round(Math.min(1, Math.max(0, f)) * absoluteMax)
    return [axis((e.clientX - r.left) / r.width), axis((e.clientY - r.top) / r.height)]
  }
  listen('pointerdown', (e) => {
    e.preventDefault()
    target.focus({ preventScroll: true })
    if (target.hasPointerCapture?.(e.pointerId) === false && e.isTrusted)
      target.setPointerCapture(e.pointerId)
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      if (contacts.size >= 10 || contacts.has(e.pointerId)) return
      let slot = 0
      while (slots.has(slot)) slot++
      slots.add(slot)
      const [x, y] = coords(e)
      const live = new Set([...contacts.values()].map((c) => c.id))
      do {
        serial = (serial + 1) & 255
      } while (live.has(serial))
      contacts.set(e.pointerId, { id: serial, slot, x, y })
      const first =
        contacts.size === 1
          ? [
              [1, touchKey, 1],
              [3, 0, x],
              [3, 1, y],
            ]
          : []
      touch.send(...first, [3, 47, slot], [3, 57, serial], [3, 53, x], [3, 54, y])
    } else if (buttons[e.button]) {
      held.add(buttons[e.button])
      mouse.send([1, buttons[e.button], 1])
    }
  })
  listen('pointermove', (e) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      const contact = contacts.get(e.pointerId)
      if (!contact) return
      const [x, y] = coords(e)
      Object.assign(contact, { x, y })
      const first =
        contacts.values().next().value === contact
          ? [
              [3, 0, x],
              [3, 1, y],
            ]
          : []
      touch.send(...first, [3, 47, contact.slot], [3, 53, x], [3, 54, y])
    } else {
      const changes = []
      if (e.movementX) changes.push([2, 0, Math.trunc(e.movementX)])
      if (e.movementY) changes.push([2, 1, Math.trunc(e.movementY)])
      mouse.send(...changes)
    }
  })
  listen('pointerup', (e) => {
    const contact = contacts.get(e.pointerId)
    if (contact) {
      contacts.delete(e.pointerId)
      slots.delete(contact.slot)
      const primary = contacts.values().next().value
      const first = primary
        ? [
            [3, 0, primary.x],
            [3, 1, primary.y],
          ]
        : [[1, touchKey, 0]]
      touch.send(...first, [3, 47, contact.slot], [3, 57, -1])
    } else if (held.delete(buttons[e.button])) mouse.send([1, buttons[e.button], 0])
  })
  listen('pointercancel', release)
  listen('contextmenu', (e) => e.preventDefault())
  listen('wheel', (e) => {
    e.preventDefault()
    const changes = []
    if (e.deltaY) changes.push([2, 8, -Math.sign(e.deltaY)])
    if (e.deltaX) changes.push([2, 6, Math.sign(e.deltaX)])
    mouse.send(...changes)
  })
  return {
    plugins: [keyboard.device, mouse.device, touch.device],
    close() {
      controller.abort()
      if (target) {
        if (previousTabIndex === null) target.removeAttribute('tabindex')
        else target.setAttribute('tabindex', previousTabIndex)
        target.style.touchAction = previousAction
      }
    },
  }
}
