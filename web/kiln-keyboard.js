// Android software keyboards usually supply input events without physical keys.
// Send to the same focus and XTest path as keyboard events on the canvas.
export function kilnKeyboard(button,entry,surface){
  const send=key=>{
    const target=surface()
    if(!target||target.hidden)return
    for(const type of ['keydown','keyup'])
      target.dispatchEvent(new KeyboardEvent(type,{key,code:key,cancelable:true}))
  }
  button.onclick=()=>{
    if(!entry.hidden){entry.blur();return}
    entry.hidden=false
    entry.value=' '
    entry.focus({preventScroll:true})
  }
  entry.onblur=()=>{entry.hidden=true;entry.value=''}
  entry.onkeydown=event=>{
    if(event.isComposing||!['Enter','Tab','Escape','Backspace','ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(event.key))return
    event.preventDefault()
    send(event.key)
  }
  entry.onbeforeinput=event=>{
    if(event.inputType==='deleteContentBackward'){event.preventDefault();send('Backspace')}
  }
  entry.oninput=event=>{
    if(event.isComposing)return
    const data=event.data??entry.value.slice(1)
    for(const key of data)if(key==='\n'||/^[ -~]$/.test(key))send(key==='\n'?'Enter':key)
    entry.value=' '
  }
}
