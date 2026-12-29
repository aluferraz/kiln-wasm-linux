// Same visual acceptance on a desktop browser and an attached test AVD.
import assert from 'node:assert/strict'

export async function exerciseFiles(p,output,trace){
  const elapsed=()=>Math.round(performance.now())
  const display=p.locator('#gnomeOutput')
  const state=()=>display.evaluate(c=>({...c.dataset}))
  const capture=name=>display.screenshot({path:output+'/'+name+'.png'})
  const next=(frames,timeout)=>p.waitForFunction(before=>
    Number(document.querySelector('#gnomeOutput').dataset.frames)>before,frames,{timeout})
  // An update to the dock may precede the first frame showing Files.
  // Measure a central region clear of the top bar, dock and notifications.
  // Use the session's own pixels, independent of the theme and wallpaper.
  await display.evaluate(canvas=>{
    const ctx=canvas.getContext('2d')
    const sample=()=>ctx.getImageData(352,288,320,224).data
    const base=sample()
    let last,ratio
    window.filesPixelsChanged=frame=>{
      if(frame===last)return ratio
      last=frame
      const current=sample()
      let changed=0
      for(let i=0;i<base.length;i+=4){
        if(Math.abs(current[i]-base[i])+Math.abs(current[i+1]-base[i+1])+
          Math.abs(current[i+2]-base[i+2])>60)changed++
      }
      return ratio=changed*4/base.length
    }
  })
  const lifecycle=async (event,timeout)=>p.waitForFunction(name=>{
    const {files,windowFrame,frames}=document.querySelector('#gnomeOutput').dataset
    if(files!==name||Number(frames)<=Number(windowFrame))return false
    const change=window.filesPixelsChanged(frames)
    return name==='shown'?change>0.5:change<0.05
  },event,{timeout,polling:50})
  const results=[]
  for(let i=0;i<2;i++){
    await p.locator('#apps').click()
    trace?.mark('open-request',{cycle:i})
    const start=elapsed()
    await p.locator('#appList button').filter({hasText:'Files · Nautilus'}).click()
    await lifecycle('shown',300000)
    const open=elapsed()-start
    trace?.mark('open-visible',{cycle:i,durationMs:open})
    const gtk=await state()
    assert.ok(gtk.gtkRenderer&&Number(gtk.gtkDraws)>0,'GTK did not submit a hardware frame')
    console.log('shown ms',open,await state())
    await capture('files-'+i)
    // Capture subsequent redraws separately. A mapped window can still
    // contain an empty view while GIO enumerates the home directory.
    if(process.env.KILN_CONTENT==='1'){
      const deadline=Date.now()+30000
      let f=Number(gtk.frames)
      for(let j=0;j<6 && Date.now()<deadline;j++){
        try{await next(f,Math.max(1,deadline-Date.now()))}
        catch(e){if(e.name==='TimeoutError')break;throw e}
        f=Number((await state()).frames)
        await capture('content-'+i+'-'+(elapsed()-start)+'ms')
      }
    }
    trace?.mark('close-request',{cycle:i})
    const closeStart=elapsed()
    await display.focus()
    await p.keyboard.press('Control+w')
    await lifecycle('closed',120000)
    const close=elapsed()-closeStart
    trace?.mark('close-visible',{cycle:i,durationMs:close})
    await capture('closed-'+i)
    console.log('closed ms',close,await state())
    results.push({open,close})
  }
  return results
}
