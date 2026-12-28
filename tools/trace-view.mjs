// A self-contained offline overview accompanies the detailed Perfetto trace.
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
const dir=process.argv[2],control=process.argv[3]
const summary=JSON.parse(await readFile(join(dir,'summary.json'),'utf8'))
const timings=control?await readFile(control,'utf8'):''
const baseline=[...timings.matchAll(/^(?:second frame|shown|closed) ms (\d+)/gm)].map(x=>Number(x[1]))
const html=await readFile(new URL('./trace-view.html',import.meta.url),'utf8')
await writeFile(join(dir,'index.html'),html.replace('/* CAPTURE */',()=>JSON.stringify({summary,baseline}).replaceAll('<','\\u003c')))
