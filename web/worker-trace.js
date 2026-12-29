// Opt in before the bundled worker runs. No clock reads or per-syscall
// wrappers in the normal path. Linux schedules inside Wasm, so the timings
// below measure host-side lifecycle work, not guest CPU or scheduler time.
function shortName(value) {
  // Lowland labels workers "comm (pid)". The number can identify the
  // spawner rather than the new thread. Never log paths or command lines.
  const comm = String(value ?? '').replace(/ \(\d+\)$/, '')
  return /^[\w.:+-]{1,16}$/.test(comm) ? comm : 'worker'
}

export function createTaskTrace(name) {
  if(!enabled)return
  const task = shortName(name ?? globalThis.name)
  const id = () => crypto.randomUUID()
  const now = () => performance.now()
  let worker, role, started, entered, waiting, copyStart
  let flushed = false,flushJit
  function emit(name, fields) {
    console.debug('KILN_TRACE ' + JSON.stringify({
      ...fields, name, ts: performance.timeOrigin + now(), worker, task, role,
    }))
  }
  function flush() {
    if (!flushed) flushJit?.()
    flushed = true
  }
  return {
    emit, bindJit(fn){flushJit=fn},
    start(init) {
      worker = init.traceId ?? id()
      role = init.exec ? 'exec' : init.copy ? 'copy' : init.user ? 'share' : 'kernel'
      started = now()
      performance.mark('kiln-worker:' + worker)
      emit('worker-start')
    },
    spawn(name, mode) {
      const child = id()
      emit('worker-spawn', {
        child, childTask: shortName(name), childRole: ['kernel', 'share', 'copy', 'exec'][mode],
      })
      return child
    },
    copying() { copyStart = now() },
    copied(bytes) { emit('worker-copy', { bytes, durationMs: now() - copyStart }) },
    ready() { emit('worker-ready', { durationMs: now() - started }) },
    beforeWait() { waiting = now() },
    afterWait(resumed) {
      emit('worker-exec-wait', { durationMs: now() - waiting, resumed })
    },
    enter() {
      entered = now()
      emit('worker-enter')
    },
    user() {
      emit('worker-user', { durationMs: now() - entered })
    },
    prepareExec() { flushJit?.() },
    exec() {
      role = 'exec'
      entered = now()
      emit('worker-exec-in-place')
    },
    handoff() {
      flush()
      emit('worker-handoff')
    },
    exit() {
      flush()
      emit('worker-exit', { durationMs: now() - started })
    },
  }
}

const enabled = (globalThis.KILN_TRACE === true ||
  (globalThis.location && new URL(globalThis.location.href).searchParams.get('kilnTrace')==='1'))
