import { V86 } from 'v86'

let vm
let pending = []
let booting = true
let tail = ''
const decoder = new TextDecoder()
function flush() {
  const bytes = Uint8Array.from(pending)
  pending = []
  if (booting) tail = (tail + decoder.decode(bytes)).slice(-32)
  postMessage(bytes, [bytes.buffer])
  // This Buildroot image starts a login shell on ttyS0 with PS1='\W% '.
  if (booting && tail.endsWith('~% ')) {
    booting = false
    postMessage('ready')
  }
}
async function start({ base, snapshot }) {
  async function load(name) {
    const response = await fetch(new URL(name, base))
    if (!response.ok) throw Error(name + ' unavailable (HTTP ' + response.status + ')')
    return { buffer: await response.arrayBuffer() }
  }
  const [bios, vga_bios, bzimage] = await Promise.all(['seabios.bin', 'vgabios.bin', 'linux'].map(load))
  vm = new V86({
    bios, vga_bios, bzimage,
    initial_state: snapshot ? { buffer: snapshot } : undefined,
    async wasm_fn(imports) {
      for (const name of ['v86.wasm', 'v86-fallback.wasm']) {
        try {
          const { buffer } = await load(name)
          return (await WebAssembly.instantiate(buffer, imports)).instance.exports
        } catch (error) {
          if (!(error instanceof WebAssembly.CompileError) || name.includes('fallback')) throw error
        }
      }
    },
    memory_size: 128 * 1024 * 1024,
    cmdline: 'console=ttyS0 tsc=reliable random.trust_cpu=on',
    filesystem: {},
    autostart: true,
    disable_keyboard: true,
    disable_mouse: true,
    disable_speaker: true,
  })
  if (snapshot) {
    booting = false
    vm.add_listener('emulator-started', () => postMessage('ready'))
  }
  vm.add_listener('serial0-output-byte', byte => {
    if (!pending.length) setTimeout(flush, 5)
    pending.push(byte)
  })
  vm.add_listener('emulator-stopped', () => postMessage('stopped'))
}
onmessage = ({data}) => {
  if (data.base) start(data).catch(error => postMessage({ error: error.message }))
  else if (data === 'save') {
    vm.save_state().then(buffer => postMessage({ snapshot: buffer }, [buffer]))
      .catch(error => postMessage({ saveError: String(error) }))
  }
  else vm.serial_send_bytes(0, data)
}

self.onunhandledrejection = event => postMessage({ error: String(event.reason) })
