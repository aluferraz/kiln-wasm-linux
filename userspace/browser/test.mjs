// Local rendering check only. Never run the single-process unauthenticated
// test profile on external pages or with host mounts, credentials or data.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createKernel} from '../../native.mjs'

const out=process.env.KILN_EVIDENCE||'build/browser/guest'
await mkdir(out,{recursive:true})
const started=performance.now()
const ms=()=>Math.round(performance.now()-started)
const controller=new AbortController()
const limit=setTimeout(()=>controller.abort(),480000)
const vm=await createKernel({distro:'kiln-browser',mem:3072,cpus:1,tty:false,
  network:false,signal:controller.signal})
const env={KILN_PRIVATE_FILE_MAP:'1',KILN_CACHE_MIB:'48',KILN_JIT_CACHE:'desktop',
  DISPLAY:':0',HOME:'/tmp/browser',XDG_RUNTIME_DIR:'/tmp/browser/run',LANG:'C.UTF-8',
  NO_AT_BRIDGE:'1',GTK_USE_PORTAL:'0',DBUS_SESSION_BUS_ADDRESS:'unix:path=/tmp/disabled'}
const args=['--no-sandbox','--ozone-platform=x11','--single-process','--no-zygote',
  '--disable-dev-shm-usage','--disable-gpu','--disable-accelerated-2d-canvas',
  '--disable-software-rasterizer','--disable-extensions','--disable-background-networking',
  '--disable-sync','--disable-component-update','--disable-default-apps',
  '--disable-features=MediaRouter,Translate,OptimizationHints,BackForwardCache,AudioServiceOutOfProcess',
  '--disable-crash-reporter','--disable-breakpad','--disable-crashpad-for-testing',
  '--disable-audio-output','--mute-audio','--disable-audio-input',
  '--no-first-run','--no-default-browser-check','--no-proxy-server','--disable-background-timer-throttling',
  '--disable-renderer-backgrounding','--num-raster-threads=1','--disable-smooth-scrolling',
  '--disable-component-extensions-with-background-pages',
  '--disable-backgrounding-occluded-windows','--disable-domain-reliability','--disable-threaded-animation',
  '--disable-print-preview','--disable-background-mode','--password-store=basic',
  '--user-data-dir=/tmp/browser/profile','--window-size=680,500','--enable-logging=stderr',
  '--log-level=1','--js-flags=--max-old-space-size=128','--app=file:///tmp/kiln.html']
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const shell=(line,options={})=>vm.exec('/run/busybox',['sh','-ec',line],
  {cwd:'/tmp',env,timeout:40000,signal:controller.signal,...options})
const marker='Kiln check 42'

// xwd's file header is big endian, its pixel byte order belongs to Xvfb.
function checkImage(b){
  assert.ok(b.length>=100)
  const u=i=>b.readUInt32BE(i*4)
  assert.equal(u(1),7)
  assert.equal(u(2),2)
  assert.equal(u(7),0)
  assert.equal(u(11),32)
  assert.deepEqual([u(14),u(15),u(16)],[0xff0000,0xff00,0xff])
  const width=u(4),height=u(5),offset=u(0)+12*u(19),stride=u(12)
  assert.ok(width>=240&&height>=150&&stride>=width*4&&offset+height*stride<=b.length)
  let green=0
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=offset+stride*y+4*x
    if(b[i]===0x73&&b[i+1]===0xbc&&b[i+2]===0x12)green++
  }
  return {width,height,green}
}

try{
  assert.equal(vm.metrics().network,false)
  const setup=await shell(`
    /run/busybox mkdir -p /tmp/browser/run
    /run/busybox chown -R 65534:65534 /tmp/browser
    /run/busybox chmod 700 /tmp/browser /tmp/browser/run
    /run/busybox cat >/tmp/kiln.html <<'HTML'
<!doctype html><title>Kiln browser check</title><body style="background:#12bc73;color:#101418;font:bold 38px sans-serif">Chromium in Linux <script>document.body.append(' / '+(6*7));document.title='Kiln check '+(6*7)</script></body>
HTML
    for n in $(/run/busybox seq 1 180); do
      if test -S /tmp/.X11-unix/X0; then break; fi
      /run/busybox sleep 0.1
    done
    test -S /tmp/.X11-unix/X0
  `)
  assert.equal(setup.exitCode,0,setup.stderr)
  console.log('X11 socket ready',ms())
  const task=await vm.spawn('/bin/su',['-p','-s','/bin/sh','nobody','-c',
    'test "$(id -u)" = 65534 || exit 1; exec /usr/lib/chromium/chromium '+args.join(' ')],
    {env,cwd:'/tmp/browser',pty:false,timeout:30000})
  const consume=async stream=>{
    for await(const bytes of stream)process.stderr.write(bytes)
  }
  const drain=Promise.all([consume(task.stdout),consume(task.stderr)])
  let captured=false
  while(!controller.signal.aborted){
    const exited=await Promise.race([task.ended,delay(8000)])
    if(exited)throw Error('Chromium exited before a verified frame: '+JSON.stringify(exited))
    const tree=await shell('xwininfo -root -tree')
    assert.equal(tree.exitCode,0,tree.stderr)
    await writeFile(join(out,'tree.txt'),tree.stdout)
    const id=tree.stdout.split('\n').find(line=>line.includes(marker))?.trim().match(/^0x[\da-f]+/i)?.[0]
    if(!id)continue
    const shot=await shell('xwd -silent -id '+id,{encoding:'buffer'})
    assert.equal(shot.exitCode,0,String(shot.stderr))
    const stats=checkImage(shot.stdout)
    if(stats.green<stats.width*stats.height*0.2)continue
    await writeFile(join(out,'chromium.xwd'),shot.stdout)
    console.log(JSON.stringify({ms:ms(),title:marker,...stats}))
    captured=true
    break
  }
  assert.ok(captured,'No rendered Chromium test window before timeout')
  await task.kill('SIGTERM')
  await Promise.race([drain,delay(1000)])
}finally{
  clearTimeout(limit)
  await vm.stop()
}
