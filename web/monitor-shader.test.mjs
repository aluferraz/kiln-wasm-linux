import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {monitorShader} from './monitor-shader.js'
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  const vertex=monitorShader('#version 100\nattribute vec2 pos; varying vec2 uv; void main(){uv=pos;gl_Position=vec4(pos,0.,1.);}',false)
  const fragment=monitorShader('#ifdef GL_KILN_UNUSED\n#extension GL_KILN_UNUSED : enable\n#endif\nprecision highp float; varying vec2 uv; uniform int radius; void main(){float sum=0.; for(int i=0;i<radius;i++)sum+=0.25;gl_FragColor=vec4(sum,uv.x,uv.y,1.);}',true)
  assert.equal(monitorShader(fragment,true),fragment)
  const result=await page.evaluate(({vertex,fragment})=>{
    const gl=new OffscreenCanvas(1,1).getContext('webgl2')
    const p=gl.createProgram()
    for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
      const s=gl.createShader(type)
      gl.shaderSource(s,source);gl.compileShader(s)
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s))
      gl.attachShader(p,s)
    }
    gl.linkProgram(p)
    if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p))
    gl.useProgram(p)
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW)
    const pos=gl.getAttribLocation(p,'pos')
    gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);gl.enableVertexAttribArray(pos)
    return [1,3].map(radius=>{
      gl.uniform1i(gl.getUniformLocation(p,'radius'),radius)
      gl.drawArrays(gl.TRIANGLES,0,3)
      const px=new Uint8Array(4)
      gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px)
      return px[0]
    })
  },{vertex,fragment})
  assert.deepEqual(result,[64,191])
  console.log('Uniform loop readback',result)
}finally{await browser.close()}
