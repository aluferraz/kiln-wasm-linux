import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Readable, Writable } from 'node:stream'
// Numbering belongs to the ARM64 Linux guest even when the host is macOS.
const linuxSignals =
  'HUP INT QUIT ILL TRAP ABRT BUS FPE KILL USR1 SEGV USR2 PIPE ALRM TERM STKFLT CHLD CONT STOP TSTP TTIN TTOU URG XCPU XFSZ VTALRM PROF WINCH IO PWR SYS'.split(
    ' ',
  )

function dimension(n) {
  if (!Number.isInteger(n) || n < 1 || n > 65535)
    throw RangeError('Invalid terminal dimension')
  return String(n)
}

export function launch(
  id,
  docker,
  flags,
  file,
  args,
  { pty = true, cols = 80, rows = 24 } = {},
) {
  const token = randomUUID()
  const proc = spawn('docker', [
    ...flags,
    id,
    '/.kiln',
    pty ? 'tty' : 'pipe',
    token,
    dimension(cols),
    dimension(rows),
    file,
    ...args,
  ])
  const ended = new Promise((resolve) => {
    proc.once('error', () => resolve({ type: 'error', code: 125 }))
    proc.once('close', (code) => resolve({ type: 'exit', code: code ?? 125 }))
  })
  proc.stdin.on('error', () => {})
  async function control(command, ...params) {
    if (proc.exitCode !== null) return
    await docker(
      'exec',
      id,
      'sh',
      '-c',
      `
      for i in 1 2 3 4 5; do
        if [ -s "$1" ]; then
          pid=$(cat "$1")
          case "$pid" in *[!0-9]*|'') exit 1;; esac
          ${command}
          exit $?
        fi
        sleep .05
      done
      exit 1
    `,
      'control',
      '/tmp/.kiln-' + token,
      ...params,
    )
  }
  function kill(signal = 'SIGTERM') {
    const n =
      typeof signal === 'number'
        ? signal
        : linuxSignals.indexOf(String(signal).replace(/^SIG/, '')) + 1
    if (!Number.isInteger(n) || n < 1 || n > 31)
      throw RangeError('Unknown signal')
    return control('kill -"$2" "-$pid"', String(n))
  }
  const session = { ended, kill, close: () => kill('SIGHUP') }
  if (pty) {
    const output = Readable.toWeb(proc.stdout)
    proc.stderr.on('data', (bytes) => {
      if (!proc.stdout.destroyed) proc.stdout.push(bytes)
    })
    return {
      ...session,
      output,
      write(bytes) {
        return new Promise((resolve, reject) =>
          proc.stdin.write(bytes, (e) => (e ? reject(e) : resolve())),
        )
      },
      resize(cols, rows) {
        return control(
          'stty cols "$2" rows "$3" < "/proc/$pid/fd/0"',
          dimension(cols),
          dimension(rows),
        )
      },
    }
  }
  return {
    ...session,
    stdin: Writable.toWeb(proc.stdin),
    stdout: Readable.toWeb(proc.stdout),
    stderr: Readable.toWeb(proc.stderr),
  }
}
