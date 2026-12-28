// Post-benchmark checks only. Nothing is installed in the guest, and no
// service queries run while GNOME or the benchmark applications start.
import {randomBytes} from 'node:crypto'

const system=['gdm.service','user@1000.service']
const user=['gnome-session@ubuntu.target','org.gnome.Shell@ubuntu.service']

function command(tag){
  // One systemctl call per manager. Keep the two units' states separate:
  // is-active with multiple arguments succeeds if only one is active.
  const show='show --no-pager -p Id,ActiveState,SubState,MainPID,ActiveEnterTimestampMonotonic '
  const query=[
    'export SYSTEMD_COLORS=0 SYSTEMD_PAGER=cat LC_ALL=C.UTF-8',
    'if [ -S /run/user/1000/wayland-0 ]; then echo WAYLAND; fi',
    'systemctl '+show+system.join(' '),
    'echo',
    'runuser -u ubuntu -- env XDG_RUNTIME_DIR=/run/user/1000 systemctl --user '+show+user.join(' '),
    'echo BOOT',
    'systemd-analyze --no-pager time',
    'echo CHAIN',
    'systemd-analyze --no-pager critical-chain graphical.target',
  ].join('; ')
  // xterm only exposes visible rows. Page a single stream through HVC0.
  // Prefix each line so unrelated kernel messages are ignored. The echoed
  // shell command never contains a literal data or completion marker.
  return '( t='+tag+'; n=0; { '+query+'; } 2>&1 | /run/busybox base64 -w 44 | '+
    '{ while IFS= read -r line; do echo "$t:$n:$line"; n=$((n+1)); '+
    'if [ $((n%6)) = 0 ]; then echo "$t:$n:MORE!"; read -r ack </dev/hvc0 || exit 1; fi; '+
    'done; echo "$t:$n:END!"; } )'
}

function parse(text){
  const [units,bootTime='',criticalChain='']=text.split(/^(?:BOOT|CHAIN)\r?$/m)
  const services={}
  for(const block of units.split(/\n\s*\n/)){
    const fields=Object.fromEntries([...block.matchAll(/^(\w+)=(.*)$/gm)].map(([,key,value])=>[key,value]))
    if(fields.Id)services[fields.Id]=fields
  }
  const missing=[...system,...user].filter(unit=>services[unit]?.ActiveState!=='active')
  const wayland=/^WAYLAND$/m.test(units)
  if(!wayland||missing.length)throw Error('Managed session check failed for '+[...missing,...(wayland?[]:['wayland-0'])].join(', ')+'\n'+text)
  return {wayland,services,bootTime:bootTime.trim(),criticalChain:criticalChain.trim()}
}

export async function verifyManaged(page,timeoutMs=240000){
  const started=Date.now(),tag=randomBytes(4).toString('hex')
  const remaining=()=>Math.max(1,timeoutMs-(Date.now()-started))
  const preview=page.locator('#hidePreview')
  const restore=await preview.isVisible()
  const terminal=page.locator('#terminal')
  const data=[]
  try{
    if(restore)await preview.click({timeout:remaining()})
    await terminal.click({timeout:remaining()})
    await page.keyboard.type(command(tag))
    await page.keyboard.press('Enter')
    for(;;){
      const result=await page.waitForFunction(({tag,start})=>{
        const text=document.querySelector('#terminal .xterm-rows').innerText
        const pattern=new RegExp(tag+':(\\d+):(MORE!|END!|[A-Za-z0-9+/=]+)','g')
        const lines=[]
        for(const [,number,value] of text.matchAll(pattern)){
          if(+number<start||(+number===start&&value==='MORE!'))continue
          if(+number!==start+lines.length)return false
          if(value==='MORE!'||value==='END!')return {lines,done:value==='END!'}
          lines.push(value)
        }
        return false
      },{tag,start:data.length},{timeout:remaining(),polling:100})
      const {lines,done}=await result.jsonValue()
      await result.dispose()
      data.push(...lines)
      if(done)break
      await page.keyboard.press('Enter')
    }
    return {...parse(Buffer.from(data.join(''),'base64').toString()),elapsedMs:Date.now()-started}
  }finally{
    if(restore&&await page.locator('#showQt').isVisible())await page.locator('#showQt').click()
  }
}
