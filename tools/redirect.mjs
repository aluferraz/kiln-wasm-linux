// Keep the former HTTP bookmark usable. The browser needs HTTPS for shared memory.
import {createServer} from 'node:http'
const [address,name]=process.argv.slice(2)
if(!address||!name||!/^[a-z0-9.-]+\.ts\.net$/.test(name)) throw Error('Expected a Tailscale IP and DNS name')
const location='https://'+name+':4174/'
createServer((req,res)=>{
  if(![name+':4173',address+':4173'].includes(req.headers.host))return res.writeHead(403).end()
  res.writeHead(307,{Location:location,'Cache-Control':'no-store'}).end()
}).listen(4173,address)
