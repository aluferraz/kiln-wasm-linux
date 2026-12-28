// Opt in before the bundled worker runs. No clock reads or per-syscall
// wrappers in the normal path. Linux schedules inside Wasm, so the timings
// below measure host-side lifecycle work, not guest CPU or scheduler time.
function shortName(value) {
  // Lowland labels workers "comm (pid)". The number can identify the
  // spawner rather than the new thread. Never log paths or command lines.
  const comm = String(value ?? '').replace(/ \(\d+\)$/, '')
  return /^[\w.:+-]{1,16}$/.test(comm) ? comm : 'worker'
}

function createTrace() {
  const task = shortName(globalThis.name)
  const id = () => crypto.randomUUID()
  const now = () => performance.now()
  let worker, role, started, entered, waiting, copyStart
  let flushed = false
  function emit(name, fields) {
    console.debug('KILN_TRACE ' + JSON.stringify({
      ...fields, name, ts: performance.timeOrigin + now(), worker, task, role,
    }))
  }
  function flush() {
    if (!flushed) globalThis.__kilnFlushJit?.()
    flushed = true
  }
  return {
    start(init) {
      worker = init.traceId ?? id()
      role = init.exec ? 'exec' : init.copy ? 'copy' : init.user ? 'share' : 'kernel'
      started = now()
      performance.mark('kiln-worker:' + worker)
      globalThis.__kilnTrace = emit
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
    prepareExec() { globalThis.__kilnFlushJit?.() },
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

export const workerTrace = (globalThis.KILN_TRACE === true ||
  (globalThis.location && new URL(globalThis.location.href).searchParams.get('kilnTrace')==='1')) ? createTrace() : undefined
