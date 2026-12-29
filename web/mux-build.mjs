// Adapt the pinned Lowland sources during web/assets.js. Keep the native
// synchronous entry path available to engines without JSPI.
import {readFile,writeFile} from 'node:fs/promises'
export async function installLanes(patch){
  const boot='machine/boot.ts',worker='machine/worker.ts'
  await patch(boot,'import type { ForwardedInitMessage', 'import { laneCount, waits } from "../../lanes.js"\nimport type { ForwardedInitMessage')
  await patch(boot,'    const start_worker =',`    const count = platform.growth_can_crash ? 0 : laneCount(vmlinux,options.cpus,
      typeof document==="undefined" ? undefined : new URL(document.URL).searchParams.get("lanes"))
    const lanes = []
    let ticket=0
    const usage=new Map()
    const totals={tasks:0,active:0,peak:0,hits:0,misses:0}
    const start_worker =`)
  await patch(boot,'      const worker = platform.spawn_worker(name);',`      const multiplex = count && init.type==="forwarded_init" && !init.idle
      const slot = multiplex ? ticket++ % count : -1
      if(multiplex){
        init.pooled=true
        totals.tasks++
        totals.active++
        totals.peak=Math.max(totals.peak,totals.active)
        const existing=lanes[slot]
        if(existing){
          existing.postMessage(init,[init.port])
          return
        }
      }
      const worker = platform.spawn_worker(multiplex ? "kiln-lane-"+slot : name);
      if(multiplex){
        lanes[slot]=worker
        init.kernel={vmlinux,memory:wasm_memory}
      }`)
  await patch(boot,'            case "spawn_worker":',`            case "lane_usage":
              usage.set(worker,message.metrics)
              break
            case "task_exit":
              totals.active--
              totals.hits+=message.hits
              totals.misses+=message.misses
              break
            case "spawn_worker":`)
  await patch(boot,'                  port: message.port,','                  port: message.port,\n                  idle: message.idle,')
  await patch(boot,'      profileAddress: () =>','      laneStats: () => ({...totals,lanes:lanes.length,workers:workers.size,usage:[...usage.values()]}),\n      profileAddress: () =>')
  await patch(boot,'    instance = (await WebAssembly.instantiate(vmlinux, imports))', '    Object.assign(imports.kernel,waits(wasm_memory,false))\n    instance = (await WebAssembly.instantiate(vmlinux, imports))')
  await patch(worker,'import { platform }','import { waits,codeStore,translatorRegistry } from "../../lanes.js"\nimport { platform }')
  await patch(worker,'function quit(): void {',`let pooled=false
let laneKernel
let store
const libraryMetrics={bindings:0,reuses:0,shared:0}
const translators=translatorRegistry()
let previousHits=0,previousMisses=0
function launch(task){
const workerTrace=createTaskTrace(task.taskName)
function quit(): void {
  if(pooled){
    workerTrace?.exit()
    const {hits,misses}=store.stats()
    post({type:"task_exit",hits:hits-previousHits,misses:misses-previousMisses})
    previousHits=hits
    previousMisses=misses
    return
  }`)
  await patch(worker, 'compiler(context.memory, () => created)', 'compiler(context.memory, () => created, pooled ? context.module : null,libraryMetrics,workerTrace)')
  await patch(worker,'module = new WebAssembly.Module(bytes);','module = pooled ? store.compile(bytes) : new WebAssembly.Module(bytes);')
  await patch(worker,'pending = { image: { module, minimum_pages:', 'pending = { image: { ...(pooled ? translators.accept(module,bytes) : {module}), minimum_pages:')
  await patch(worker,'module: image.module,','module: image.module, imageBytes: image.imageBytes,')
  await patch(worker,'module: exec.module,','...(pooled ? translators.accept(exec.module,exec.imageBytes) : {module:exec.module}),')
  await patch(worker,'  user.memory.grow(0);','  if(pooled && user.imageBytes)Object.assign(user,translators.accept(user.module,user.imageBytes))\n  user.memory.grow(0);')
  await patch(worker,'return { module: user.module, ...copied };','return { module: user.module, imageBytes:user.imageBytes, ...copied };')
  // Every new kernel memory wrapper can charge its entire byte length to
  // V8 external memory. Send the shared kernel exactly once per lane.
  await patch(worker,'          vmlinux,\n          memory,',`          ...(!pooled || (user_memory===UserMemory.None && /^entry[0-9]+$/.test(name)) ? {vmlinux,memory} : {}),`)
  await patch(worker,'            name,\n            port:',`            name,
            idle:user_memory===UserMemory.None && /^entry[0-9]+$/.test(name),
            port:`)
  await patch(worker,'  const user = user_imports({','  const user = (pooled ? suspended_imports : user_imports)({')
  await patch(worker,'function start(init: InitMessage) {','async function start(init: InitMessage) {')
  await patch(worker,'  memory.grow(0);','  if(!pooled || !laneKernel.initialized){memory.grow(0);if(pooled)laneKernel.initialized=true}')
  await patch(worker,'    instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user)) as Instance;',`    const imports=worker_imports(init,user)
    Object.assign(imports.kernel, waits(memory,pooled))
    if(pooled){
      for(const method of ["call","call_signal_handler","call_siginfo_handler"])
        imports.user[method]=new WebAssembly.Suspending(imports.user[method])
    }
    instance = new WebAssembly.Instance(vmlinux, imports) as Instance;`)
  await patch(worker,'const outcome = Atomics.wait(exec.control, EXEC_HANDOFF, HANDOFF_WAIT);',`const outcome = pooled
        ? await Atomics.waitAsync(exec.control,EXEC_HANDOFF,HANDOFF_WAIT,500).value
        : Atomics.wait(exec.control,EXEC_HANDOFF,HANDOFF_WAIT);`)
  await patch(worker,'    instance.exports.__indirect_function_table.get(fn >>> 0)!(arg);',`    const entry=instance.exports.__indirect_function_table.get(fn>>>0)
    if(pooled)await WebAssembly.promising(entry)(arg)
    else entry(arg)`)
  await patch(worker,'      const { port } = message;',`      const { port } = message;
          if(message.kernel)laneKernel=message.kernel
          if(message.pooled && !pooled){
            pooled=true
            store=codeStore()
            setInterval(()=>post({type:"lane_usage",metrics:{...libraryMetrics,joined:translators.stats(),...store.stats()}}),2000)
            globalThis.__kilnCompile=store.compile
          }`)
  await patch(worker,'          start(data as InitMessage);',`          if(pooled)Object.assign(data,laneKernel)
          launch(data as InitMessage).catch(fatal);`)
  await patch(worker,'    start(message);','    launch(message).catch(fatal);')
  await patch(worker,'platform.listen(parent, {','return start(task)\n}\nfunction fatal(error){setTimeout(()=>{throw error},0)}\nplatform.listen(parent, {')
  // A suspension must never cross a JS frame. Generate matching entry
  // adapters for calls into userspace and both signal handler ABIs.
  const file='.lowland/'+worker
  const text=await readFile(file,'utf8')
  const begin=text.indexOf('function user_imports(')
  const end=text.indexOf('function take_user_context(')
  if(begin<0||end<=begin)throw Error('Unexpected user adapter')
  let adapter=text.slice(begin,end)
  for(const [from,to] of [
    ['function user_imports(', 'function suspended_imports('],
    ['function run_handler(', 'async function run_handler('],
    ['      handler();','      await handler();'],
    ['function call_start(): void','async function call_start()'],
    ['(instance!.exports._start as () => void)();','await WebAssembly.promising(instance!.exports._start)();'],
    ['      call() {','      async call() {'],
    ['          call_entry();','          await call_entry();'],
    ['        call_entry = () => {','        call_entry = async () => {'],
    ['          user_function(fn)(arg);','          await WebAssembly.promising(user_function(fn))(arg);'],
    ['      call_signal_handler(fn, sig) {','      async call_signal_handler(fn, sig) {'],
    ['      call_siginfo_handler(trampoline, fn, sig) {','      async call_siginfo_handler(trampoline, fn, sig) {'],
    ['return run_handler(() => f(sig))','return await run_handler(() => WebAssembly.promising(f)(sig))'],
    ['if (!run_handler(() => f(fn, sig)))','if (!await run_handler(() => WebAssembly.promising(f)(fn, sig)))']
  ]){
    if(!adapter.includes(from))throw Error('Unexpected JSPI adapter: '+from)
    adapter=adapter.replace(from,to)
  }
  await writeFile(file,text.slice(0,begin)+adapter+text.slice(begin))
}
