import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { checkpoint, timestamp } from './checkpoint.js'
import { createKernel } from './kernel.js'

const el = selector => document.querySelector(selector)
const terminal = new Terminal({
  cursorBlink: true,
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
  el('#size').textContent = terminal.cols + ' × ' + terminal.rows
}).observe(el('#terminal'))
let machine
let started
let saved
let storageAvailable = false
let busy = false
let booting = true

function updateControls() {
  el('#stop').disabled = !machine || busy
  el('#restart').disabled = booting || busy
  el('#save').disabled = !storageAvailable || !machine || busy
  el('#restore').disabled = !saved || busy || booting
  el('#forget').disabled = !saved || busy
}
function showCheckpoint() {
  el('#saved').textContent = saved ? 'Saved locally · ' + new Date(saved).toLocaleString() : 'No local save'
  updateControls()
}
timestamp().then(time => {
  storageAvailable = true
  saved = time
  showCheckpoint()
}).catch(() => { el('#saved').textContent = 'Local storage unavailable' })

const tools = document.querySelectorAll('.tools button')
function setStatus(status) {
  el('#status').textContent = status
  el('#status').className = status.toLowerCase()
  booting = status === 'Booting'
  updateControls()
  el('#restart span').textContent = machine ? 'Restart' : 'Start'
  tools.forEach(button => button.disabled = !machine)
}
setInterval(() => {
  if (!machine) return
  const seconds = Math.floor((performance.now() - started)/1000)
  el('time').textContent = [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60]
    .map(n => String(n).padStart(2,'0')).join(':')
}, 1000)

async function boot(snapshot) {
  machine = null
  setStatus('Booting')
  el('time').textContent = '00:00:00'
  terminal.reset()
  terminal.writeln(snapshot ? 'Restoring checkpoint…' : 'Booting Linux 6.8.12 in WebAssembly…')
  try {
    const vm = await createKernel({snapshot, onOutput: data => terminal.write(data)})
    machine = vm
    vm.exited.then(({code}) => {
      if (vm !== machine) return
      machine = null
      setStatus(code ? 'Failed' : 'Stopped')
      terminal.writeln(code ? '\r\nMachine failed.' : '\r\nMachine stopped.')
    })
    started = performance.now()
    if (snapshot) terminal.writeln('Checkpoint restored. Press Enter at a shell to redraw the prompt.')
    else vm.write(`hostname kiln; export TERM=xterm PS1='\\[\\033[32m\\]root@kiln\\[\\033[0m\\]:\\w # '; stty cols ${terminal.cols} rows ${terminal.rows}; clear; uname -srmo; cat /etc/issue; id\r`)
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

for (const button of document.querySelectorAll('.checkpoint button')) {
  button.onclick = async () => {
    const action = button.id
    if (action === 'forget' && !confirm('Delete the local checkpoint? This cannot be undone.')) return
    if (action === 'save' && saved && !confirm('Overwrite the local checkpoint?')) return
    if (action === 'restore' && !confirmReplace('Restore the local checkpoint?')) return
    busy = true
    updateControls()
    el('#saved').textContent = {save:'Saving…', restore:'Restoring…', forget:'Deleting…'}[action]
    try {
      if (action === 'restore') {
        const state = await checkpoint(saved, 'load')
        if (!state) throw Error('Checkpoint unavailable')
        machine?.stop()
        await boot(state)
      } else {
        saved = await checkpoint(saved, action, action === 'save' ? await machine.snapshot() : undefined)
      }
    } catch (error) {
      alert('Could not ' + action + ' checkpoint. ' + error.message)
    } finally {
      busy = false
      showCheckpoint()
      terminal.focus()
    }
  }
}
