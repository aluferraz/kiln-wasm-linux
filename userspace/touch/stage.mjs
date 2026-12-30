import {mkdir,link,rm,cp,copyFile,rename} from 'node:fs/promises'
import {splitAssets} from '../../web/split-assets.mjs'
const dir='build/touch/guest',name='ubuntu-touch.erofs'
await mkdir(dir,{recursive:true})
await rm(dir+'/'+name,{force:true})
await link('build/'+name,dir+'/'+name)
await splitAssets(dir)
for(const target of ['web/public/guest','web/dist/guest']){
  await mkdir(target,{recursive:true})
  await cp(dir+'/chunks',target+'/chunks',{recursive:true,force:false})
  await copyFile(dir+'/'+name+'.json',target+'/'+name+'.tmp')
  await rename(target+'/'+name+'.tmp',target+'/'+name+'.json')
}
