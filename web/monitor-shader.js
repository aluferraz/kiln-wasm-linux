// Cogl can emit GLSL ES 1.00 even on an ES 3 context. WebGL's 1.00
// validator rejects uniform loop bounds. Upgrade both stages for WebGL 2
// so they agree at link time and retain the original run-time loop bound.
export function monitorShader(source,fragment){
  const version=/^[ \t]*#[ \t]*version[ \t]+(\d+)[^\n]*/m
  const found=version.exec(source)
  if(found && found[1]!=='100')return source
  let body=source.replace(version,'')
  body=body.replace(/\battribute\b/g,'in')
    .replace(/\bvarying\b/g,fragment?'in':'out')
    .replace(/\b(texture2D|textureCube|texture2DProj|texture2DLod|textureCubeLod)\b(?=\s*\()/g,
      (_,name)=>name.endsWith('Proj')?'textureProj':name.endsWith('Lod')?'textureLod':'texture')
  if(fragment && /\bgl_FragColor\b/.test(body)){
    const glOutput='kilnMonitorColor'
    // Keep extension directives ahead of any non-preprocessor declarations.
    body=body.replace(/\bgl_FragColor\b/g,glOutput)
    const offset=[...body.matchAll(/^[ \t]*#\s*extension\b[^\n]*/gm)].at(-1)
    const at=offset?offset.index+offset[0].length:0
    body=body.slice(0,at)+'\nout highp vec4 '+glOutput+';\n'+body.slice(at)
  }
  return '#version 300 es\n'+body
}
