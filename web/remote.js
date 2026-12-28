// One frame can span many Linux pipe reads. Allocate only after validating its length.
export async function frames(stream, consume) {
  const header = new Uint8Array(5)
  let body, used = 0
  for await (const chunk of stream) {
    for (let i = 0; i < chunk.length;) {
      const target = body || header
      const n = Math.min(chunk.length - i, target.length - used)
      target.set(chunk.subarray(i,i+n), used)
      i += n
      used += n
      if (used !== target.length) continue
      used = 0
      if (body) {
        consume(String.fromCharCode(header[0]), body)
        body = undefined
      } else {
        const length = new DataView(header.buffer).getUint32(1)
        if (!length || length > 4194304) throw Error('Invalid Chiaki frame size')
        body = new Uint8Array(length)
      }
    }
  }
  if (body || used) throw Error('Truncated Chiaki frame')
}

const keys = ['KeyX','KeyZ','KeyA','KeyS','ArrowLeft','ArrowRight','ArrowUp','ArrowDown',
  'KeyQ','KeyW',null,null,'Enter','Backspace','Space','Escape']
const buttons = [0,1,2,3,14,15,12,13,4,5,10,11,9,8,17,16]
export function controller(pad, down) {
  const bytes = new Uint8Array(14), view = new DataView(bytes.buffer)
  const bits = buttons.reduce((v,b,i) =>
    pad?.buttons[b]?.pressed || down.has(keys[i]) ? v | (1<<i) : v, 0)
  view.setUint32(0,bits,true)
  for(let i=0;i<2;i++) bytes[4+i] = Math.round((pad?.buttons[6+i]?.value || 0)*255)
  for(let i=0;i<4;i++) view.setInt16(6+2*i, Math.round((pad?.axes[i] || 0)*32767),true)
  return bytes
}

export function controls(writer, fail, target=window) {
  const down = new Set()
  let last, busy = false
  function key(e) {
    if(!keys.includes(e.code)) return
    e.preventDefault()
    if(e.type==='keydown') down.add(e.code)
    else down.delete(e.code)
  }
  const clear = () => down.clear()
  target.addEventListener('keydown',key)
  target.addEventListener('keyup',key)
  window.addEventListener('blur',clear)
  target.addEventListener('blur',clear)
  const interval = setInterval(() => {
    if (busy) return
    const pad = (target===window || document.activeElement===target) && document.hasFocus() && Array.from(navigator.getGamepads?.() || []).find(p=>p?.mapping==='standard')
    const bytes = controller(pad || null,down)
    if(last && bytes.every((v,i)=>v===last[i])) return
    last = bytes
    busy = true
    writer.write(bytes).catch(fail).finally(()=>{busy=false})
  },16)
  return () => {
    clearInterval(interval)
    target.removeEventListener('keydown',key)
    target.removeEventListener('keyup',key)
    window.removeEventListener('blur',clear)
    target.removeEventListener('blur',clear)
  }
}

export function media(canvas, fail, drawn, gpu=null, fps=30) {
  if(!globalThis.VideoDecoder || !globalThis.AudioDecoder) throw Error('Playback requires WebCodecs video and audio support over HTTPS.')
  const context = !gpu && canvas.getContext('2d',{alpha:false})
  const audio = new AudioContext({sampleRate:48000})
  const resume=()=>audio.resume().catch(fail)
  resume()
  canvas.addEventListener('pointerdown',resume)
  let next = 0, stamp = 0, configuredCodec, parameterSets, waiting = true
  const video = new VideoDecoder({
    error:fail,
    output(frame) {
      try {
        if(gpu)gpu.present(frame,drawn)
        else { context.drawImage(frame,0,0,canvas.width,canvas.height); drawn() }
      } catch(e){fail(e)}
      finally { frame.close() }
    }
  })
  const sound = new AudioDecoder({
    error:fail,
    output(frame) {
      try {
        const buffer = audio.createBuffer(frame.numberOfChannels,frame.numberOfFrames,frame.sampleRate)
        for(let i=0;i<buffer.numberOfChannels;i++)
          frame.copyTo(buffer.getChannelData(i),{planeIndex:i,format:'f32-planar'})
        const source = audio.createBufferSource()
        source.buffer = buffer
        source.connect(audio.destination)
        if(next < audio.currentTime || next > audio.currentTime+0.2) next=audio.currentTime+0.025
        source.start(next)
        next += buffer.duration
      } finally { frame.close() }
    }
  })
  sound.configure({codec:'opus',numberOfChannels:2,sampleRate:48000})
  return {
    audio(data) {
      sound.decode(new EncodedAudioChunk({type:'key',timestamp:Math.round(performance.now()*1000),data}))
    },
    video(data) {
      // libchiaki sends the stream's Annex B parameter sets before the first picture.
      let idr=false, picture=false, sps=false
      for(let i=2;i+1<data.length;i++) {
        if(data[i]!==1 || data[i-1] || data[i-2]) continue
        const type = data[i+1]&31
        if(type===7) {
          sps=true
          const codec='avc1.'+Array.from(data.slice(i+2,i+5),n=>n.toString(16).padStart(2,'0')).join('')
          if(codec!==configuredCodec){
            video.configure({codec,optimizeForLatency:true,hardwareAcceleration:gpu?'prefer-hardware':'no-preference'})
            configuredCodec=codec
          }
          waiting=true
        }
        if(type===5) idr=true
        if(type===1 || type===5) picture=true
      }
      if(!picture) { if(sps) parameterSets=data; return }
      if(video.state!=='configured' || (waiting && !idr)) return
      if(idr && parameterSets && !sps) {
        const joined = new Uint8Array(parameterSets.length+data.length)
        joined.set(parameterSets); joined.set(data,parameterSets.length)
        data=joined
      }
      waiting=false
      video.decode(new EncodedVideoChunk({type:idr?'key':'delta',timestamp:stamp,data}))
      stamp+=Math.round(1000000/fps)
    },
    close() {
      if(video.state!=='closed')video.close()
      if(sound.state!=='closed')sound.close()
      canvas.removeEventListener('pointerdown',resume)
      void audio.close()
    }
  }
}
