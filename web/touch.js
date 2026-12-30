// The guest owns the UI. Keep the nested display separate from GNOME,
// including its frame counters and its X11 input channel.
export const touchApps=new Map([
  ['shell','Lomiri'],['files','File Manager'],['calculator','Calculator'],
  ['terminal','Terminal'],['settings','System Settings']
])

export function touchApp(value){
  return touchApps.has(value)?value:'shell'
}

export function touchProgress(update){
  let tail='',last=''
  const decoder=new TextDecoder()
  return data=>{
    tail=(tail+decoder.decode(data,{stream:true})).slice(-2048)
    for(const line of tail.split(/\r?\n/).slice(0,-1)){
      const match=line.match(/^KILN_TOUCH (display|session|shell|app|error)$/)
      if(match && match[1]!==last){
        last=match[1]
        update(last)
      }
    }
    tail=tail.slice(tail.lastIndexOf('\n')+1)
  }
}

export function touchMonitor(canvas,onFrame,onEvent){
  let frames=0
  return {
    touch:true,canvas,
    event(kind,value){
      if(kind==='context')canvas.dataset.renderer=value
      if(kind==='GTK context')canvas.dataset.appRenderer=value
      if(kind==='GTK frame')canvas.dataset.appDraws=String(value.draws)
      onEvent(kind,value)
    },
    frame(stats){
      if(!stats.draws)return
      canvas.dataset.frames=String(++frames)
      canvas.dataset.draws=String(stats.draws)
      onFrame(canvas,'WebGL 2 · Qt')
    }
  }
}

// Use the package entry points through the existing guest execution channel.
// Argument selection is fixed here and in touch-user. No shell input comes
// from a label, URL or a user's active terminal.
export async function launchTouchApp(vm,app){
  if(!touchApps.has(app)||app==='shell')throw Error('Unknown Lomiri app')
  const result=await vm.exec('/run/busybox',['sh','-c',`
    test -S /run/user/1000/wayland-0 || exit 1
    /usr/sbin/runuser -u ubuntu -- /usr/local/bin/touch-user "$1" </dev/null >>/run/touch-apps.log 2>&1 &
  `,'kiln',app],{timeout:30000})
  if(result.exitCode!==0)throw Error('Lomiri is still starting. Wait for the dock.')
}
