import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { consoleDevice } from './.lowland/machine/index.ts'

// Each secondary console owns an HVC device, independent Linux shell,
// xterm buffer and input stream. The primary boot console stays under
// createKernel's control. A hidden tab keeps processing its own output.
export function terminalTabs({ terminal, fit, send, resizePrimary, ready }) {
  const primary = document.querySelector('#terminal')
  const bar = document.querySelector('#console-tabs')
  const size = document.querySelector('#size')
  const encoder = new TextEncoder()
  const sessions = Array.from({ length: 9 }, (_, i) => {
    const panel = i === 0 ? primary : document.createElement('div')
    if (i) {
      panel.id = 'terminal-' + i
      panel.className = 'console-screen'
      panel.hidden = true
      panel.setAttribute('role', 'tabpanel')
      panel.setAttribute('aria-labelledby', 'console-tab-' + i)
      primary.before(panel)
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.id = 'console-tab-' + i
    button.title = 'Shell ' + (i + 1) + ' · /dev/hvc' + i + ' · Alt+' + (i + 1)
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-label', 'Shell ' + (i + 1) + ' on hvc' + i)
    button.setAttribute('aria-controls', panel.id)
    button.setAttribute('aria-keyshortcuts', 'Alt+' + (i + 1))
    button.addEventListener('click', () => activate(i))
    bar.append(button)
    return { i, panel, button }
  })
  Object.assign(sessions[0], { term: terminal, fit })
  let selected = sessions[0],
    generation = 0

  function write(data) {
    if (!ready()) return
    if (!selected.i) return send(data)
    const bytes = typeof data === 'string' ? encoder.encode(data) : data
    if (selected.online) selected.input.enqueue(bytes)
    else if (selected.queued + bytes.byteLength <= 65536) {
      selected.held.push(bytes)
      selected.queued += bytes.byteLength
    }
  }
  function wire(session) {
    session.term.onData((data) => {
      if (session === selected) write(data)
    })
    session.term.onBinary((data) => {
      if (session === selected) write(Uint8Array.from(data, (ch) => ch.charCodeAt(0)))
    })
  }
  wire(selected)

  function resize() {
    const { panel, term, fit } = selected
    if (!panel.clientWidth || !panel.clientHeight) return
    fit.fit()
    const { cols, rows } = term
    size.textContent = cols + ' × ' + rows
    for (const s of sessions) {
      if (s.term && s !== selected && (s.term.cols !== cols || s.term.rows !== rows))
        s.term.resize(cols, rows)
      if (s.i === 0) resizePrimary(cols, rows)
      else if (s.started) s.device.resize(cols, rows)
    }
  }
  function render() {
    for (const s of sessions) {
      const on = selected === s
      s.button.textContent = on ? 'hvc' + s.i : String(s.i + 1)
      s.button.setAttribute('aria-selected', String(on))
      s.button.tabIndex = on ? 0 : -1
      s.panel.hidden = !on
      if (on) delete s.button.dataset.unread
    }
  }
  function createScreen(s) {
    const { fontFamily, fontSize, lineHeight, theme, convertEol, cursorBlink } = terminal.options
    s.term = new Terminal({ fontFamily, fontSize, lineHeight, theme, convertEol, cursorBlink })
    s.fit = new FitAddon()
    s.term.loadAddon(s.fit)
    s.term.open(s.panel)
    wire(s)
    s.started = true
    // PID 1 has put a small shell launcher on this console. Activating it
    // lazily saves eight ARM64 processes when a single console is enough.
    s.input.enqueue(encoder.encode('\n'))
  }
  function activate(i) {
    const s = sessions[i]
    if (!s || !ready()) return
    selected = s
    render()
    if (!s.term) createScreen(s)
    resize()
    s.term.refresh(0, s.term.rows - 1)
    s.term.focus()
    s.button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  function output(s, data) {
    if (!s.started) return
    if (!s.online) {
      s.tail = (s.tail + s.decoder.decode(data, { stream: true })).slice(-128)
      if (s.tail.includes('kiln# ')) {
        s.online = true
        for (const bytes of s.held) s.input.enqueue(bytes)
        s.held = []
        s.queued = 0
      }
    }
    if (s !== selected) s.button.dataset.unread = ''
    return new Promise((resolve) => s.term.write(data, resolve))
  }
  function boot() {
    const token = ++generation
    selected = sessions[0]
    render()
    return sessions.slice(1).map((s) => {
      s.term?.dispose()
      s.panel.replaceChildren()
      Object.assign(s, {
        term: null,
        started: false,
        online: false,
        decoder: new TextDecoder(),
        tail: '',
        held: [],
        queued: 0,
      })
      delete s.button.dataset.unread
      s.device = consoleDevice(
        new ReadableStream({
          start(controller) {
            s.input = controller
          },
        }),
        new WritableStream({
          write(data) {
            if (generation === token) return output(s, data)
          },
        }),
      )
      return s.device
    })
  }
  function controls() {
    for (const s of sessions) s.button.disabled = !ready()
    if (!ready() && selected.i && !document.querySelector('#stop:enabled')) {
      selected = sessions[0]
      render()
      resize()
    }
  }
  document.addEventListener(
    'keydown',
    (event) => {
      if (!ready() || event.metaKey) return
      if (document.body.hasAttribute('data-kiln') && event.target instanceof HTMLCanvasElement) return
      let i
      if (event.altKey && !event.ctrlKey && !event.shiftKey && /^Digit[1-9]$/.test(event.code))
        i = Number(event.code.slice(-1)) - 1
      else if (
        (bar.contains(event.target) || (event.ctrlKey && event.shiftKey)) &&
        ['ArrowLeft', 'ArrowRight'].includes(event.key)
      )
        i = (selected.i + (event.key === 'ArrowLeft' ? 8 : 1)) % 9
      if (i === undefined) return
      event.preventDefault()
      event.stopPropagation()
      activate(i)
    },
    true,
  )
  const observer = new ResizeObserver(resize)
  for (const s of sessions) observer.observe(s.panel)
  render()
  resize()
  return { boot, write, resize, controls, focus: () => selected.term.focus() }
}
