import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { createKernel } from './kernel.js'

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
new ResizeObserver(() => {
  fit.fit()
  machine?.resize(terminal.cols, terminal.rows)
  el('#size').textContent = terminal.cols + ' × ' + terminal.rows
}).observe(el('#terminal'))
let machine
let started
const tools = document.querySelectorAll('.tools button')
function setStatus(status) {
  el('#status').textContent = status
  el('#status').className = status.toLowerCase()
  el('#stop').disabled = !machine
  el('#restart').disabled = status === 'Booting'
  el('#restart span').textContent = machine ? 'Restart' : 'Start'
  tools.forEach(button => button.disabled = !machine)
}
setInterval(() => {
  if (!machine) return
  const seconds = Math.floor((performance.now() - started)/1000)
  el('time').textContent = [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60]
    .map(n => String(n).padStart(2,'0')).join(':')
}, 1000)

async function boot() {
  machine = null
  setStatus('Booting')
  el('time').textContent = '00:00:00'
  terminal.reset()
  terminal.writeln('Booting Linux in WebAssembly…')
  try {
    const vm = await createKernel({onOutput: data => terminal.write(data)})
    machine = vm
    vm.exited.then(({code}) => {
      if (vm !== machine) return
      machine = null
      setStatus(code ? 'Failed' : 'Stopped')
      terminal.writeln(code ? '\r\nMachine failed.' : '\r\nMachine stopped.')
    })
    started = performance.now()
    vm.resize(terminal.cols, terminal.rows)
    await vm.write('uname -srmo; id\r')
    setStatus('Running')
    terminal.focus()
  } catch (error) {
    terminal.writeln('\r\nBoot failed. ' + error.message)
    setStatus('Failed')
  }
}
terminal.onData(data => machine?.write(data))
function confirmReplace(action) {
  return !machine || confirm(action + ' Unsaved changes in the running machine will be lost.')
}
el('#stop').onclick = () => {
  if (confirmReplace('Stop this machine?')) machine?.stop()
}
el('#restart').onclick = () => {
  if (!confirmReplace('Start a fresh machine?')) return
  machine?.stop()
  boot()
}
for (const button of tools) {
  button.onclick = () => {
    machine?.write(button.id === 'interrupt' ? '\x03' : button.id === 'clear' ? '\x0c' : button.textContent+'\r')
    terminal.focus()
  }
}
boot()
