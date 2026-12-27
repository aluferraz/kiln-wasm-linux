import {gpuChannel} from './accelerator.js'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { createKernel, exportDisk, importDisk, resetDisk, diskSize } from './kernel.js'

const el = selector => document.querySelector(selector)
const terminal = new Terminal({
  cursorBlink: true,
  convertEol: true,
  fontFamily: 'Menlo, Consolas, monospace',
  fontSize: matchMedia('(max-width: 640px)').matches ? 12 : 15,
  lineHeight: 1.35,
  theme: { background: '#191b1e', foreground: '#edece8', cursor: '#ff855d', green: '#91dfb2', cyan: '#92dce6' },
})
const fit = new FitAddon()
terminal.loadAddon(fit)
terminal.open(el('#terminal'))
let machine
let graphics
const preview=el('#preview')
el('#hidePreview').onclick=()=>{preview.hidden=true; terminal.focus()}
function graphicsStatus(info){
  const status=el('#gpuStatus')
  status.textContent=info ? ['WebGPU',info.vendor,info.architecture,info.isFallbackAdapter?'Software':''].filter(Boolean).join(' · ') : 'WebGPU unavailable'
  status.title=info?.description||''
}
function showGraphics(title){
  el('#scene').textContent=title
  preview.hidden=false
}
let busy = false
let started
let profile = 'base'
let cpus = 1
const tools = document.querySelectorAll('.tools button')
const diskLabel = el('#disk-status')
const diskDefault = diskLabel.textContent
new ResizeObserver(() => {
  fit.fit()
  machine?.resize(terminal.cols, terminal.rows)
  el('#size').textContent = terminal.cols + ' × ' + terminal.rows
}).observe(el('#terminal'))

function status(text) {
  el('#status').textContent = text
  el('#status').className = text.toLowerCase()
}
function controls() {
  for (const button of document.querySelectorAll('button,select')) button.disabled = busy
  el('#stop').disabled = busy || !machine
  el('#restart span').textContent = machine ? 'Restart' : 'Start'
  tools.forEach(button => button.disabled = busy || !machine)
}
setInterval(() => {
  if (!machine) return
  const seconds = Math.floor((performance.now() - started)/1000)
  el('time').textContent = [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60]
    .map(n => String(n).padStart(2,'0')).join(':')
  const mib = Math.ceil(machine.stats().memoryBytes / 1048576)
  el('#memory').textContent = mib + ' MiB RAM'
}, 1000)

// Keep shutdown, lock release, image replacement and boot strictly ordered.
async function run(action) {
  if (busy) return
  busy = true
  controls()
  try { await action() }
  catch (error) {
    if (!machine) { graphics?.close(); status('Failed') }
    terminal.writeln('\r\n' + error.message)
  } finally {
    busy = false
    controls()
    diskLabel.textContent = diskDefault
    terminal.focus()
  }
}
async function stop() {
  if (!machine) return
  const vm = machine
  try { await vm.sync() } finally { await vm.stop() }
}
async function boot() {
  status('Booting')
  el('#system').textContent = 'Linux 7.1.5 · ' + ({base:'Lowland',dev:'Lowland Dev',alpine:'Alpine 3.22',debian:'Debian 12'})[profile]
  el('time').textContent = '00:00:00'
  el('#memory').textContent = ''
  terminal.reset()
  terminal.writeln(profile === 'dev' ? 'Booting Linux with Python and Git…' : 'Booting Linux in WebAssembly…')
  terminal.write('\x1b[38;2;178;186;191m')
  preview.hidden=true
  el('#gpuStatus').textContent=navigator.gpu ? 'WebGPU' : 'WebGPU unavailable'
  graphics?.close()
  graphics=gpuChannel({canvas:el('#gpuOutput'),onStatus:graphicsStatus,onRender:showGraphics})
  const vm = await createKernel({
    plugins:[graphics.device,graphics.display],
    storage: 'persistent', profile, cpus, network: true,
    onOutput: data => terminal.write(data),
  })
  terminal.write('\x1b[0m')
  machine = vm
  vm.exited.then(({code, message}) => {
    if (vm !== machine) return
    machine = null
    graphics?.close()
    status(code ? 'Failed' : 'Stopped')
    terminal.writeln(code ? '\r\nMachine failed. ' + (message || '') : '\r\nMachine stopped.')
    controls()
  })
  started = performance.now()
  vm.resize(terminal.cols, terminal.rows)
  await vm.write('uname -srmo; id\r')
  status('Running')
}
terminal.onData(data => { if (!busy) machine?.write(data) })
function confirmStop(prompt) {
  return !machine || confirm(prompt + ' Running processes will stop. Files on the local disk will remain.')
}
el('#stop').onclick = () => { if (confirmStop('Stop this machine?')) run(stop) }
el('#restart').onclick = () => {
  if (confirmStop('Restart this machine?')) run(async () => { await stop(); await boot() })
}
el('#profile').onchange = event => {
  const next = event.target.value
  const question = next === 'dev' ? 'Switch to Dev with Python and Git (52 MiB)?' : 'Switch to ' + event.target.selectedOptions[0].text + '?'
  if (!confirmStop(question)) {
    el('#profile').value = profile
    return
  }
  run(async () => {
    await stop()
    profile = next
    await boot()
  })
}
el('#cpus').onchange = event => {
  const next = Number(event.target.value)
  if (!confirmStop('Change the CPU count and restart?')) {
    el('#cpus').value = cpus
    return
  }
  run(async () => {
    await stop()
    cpus = next
    await boot()
  })
}
for (const button of tools) {
  button.onclick = () => {
    machine?.write(button.id === 'interrupt' ? '\x03' : button.id === 'clear' ? '\x0c' : button.textContent+'\r')
    terminal.focus()
  }
}
el('#export').onclick = () => run(async () => {
  diskLabel.textContent = 'Preparing image…'
  if (machine) await machine.sync()
  const bytes = await (machine ? machine.exportDisk() : exportDisk())
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes], {type:'application/octet-stream'}))
  link.download = 'kiln-data.img'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
})
function replaceDisk(file) {
  if (file && file.size !== diskSize) return alert('Choose a 128 MiB Kiln disk image.')
  const prompt = file
    ? 'Replace the entire local disk with ' + file.name + '? Only use images you trust.'
    : 'Delete all files on the local disk and start with an empty disk?'
  if (!confirm(prompt + ' Profiles share this disk. The machine will restart. This cannot be undone.')) return
  run(async () => {
    diskLabel.textContent = file ? 'Importing…' : 'Resetting…'
    const data = file && await file.arrayBuffer()
    await stop()
    if (file) await importDisk(data)
    else await resetDisk()
    await boot()
  })
}
el('#reset').onclick = () => replaceDisk()
el('#import').onclick = () => el('#image').click()
el('#image').onchange = event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (file) replaceDisk(file)
}
run(boot)
