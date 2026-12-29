// Observe the existing serial stream. Guest status probes contend with
// login on slow devices and may outlive the session being inspected.
export function gdmProgress(render){
  const decoder=new TextDecoder()
  let tail='',stage=-1,done=false
  function advance(next){
    if(done || next<=stage)return
    stage=next
    render([
      ['Starting Ubuntu services','Waiting for systemd to start the login session.'],
      ['Waiting for GNOME Shell','System services started. Ubuntu still needs to start the desktop. This can take several minutes.'],
      ['Starting the desktop','Mutter connected to WebGL 2. Waiting for the first frame.'],
      ['GNOME input connected','Waiting for GNOME Shell to draw the desktop.'],
      ['Graphics unavailable','Mutter could not open hardware WebGL 2. Check browser graphics acceleration and restart.'],
      ['Ubuntu startup failed','Check the console below for kernel or login errors.']
    ][next])
  }
  return {
    start(){advance(0)},
    output(data){
      if(done||stage>=4)return
      tail=(tail+decoder.decode(data,{stream:true})).slice(-4096)
      const text=tail.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,'')
      if(/Kernel panic|Failed to start gdm\.service|gdm\.service: Failed with result/.test(text))advance(5)
      else if(/Reached target graphical\.target|Startup finished in /.test(text))advance(1)
    },
    graphics(){advance(2)},
    input(){advance(3)},
    failed(){advance(4)},
    finish(){done=true;tail=''}
  }
}
