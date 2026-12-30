"""Read installed package metadata from the local Docker build. No guest secrets."""
import json
import subprocess

def read(*args):
    return subprocess.check_output(
        ["docker","run","--platform","linux/arm64","--network","none",
         "--rm","kiln-os:3.24",*args],text=True)

packages=[]
for record in read("cat","/lib/apk/db/installed").split("\n\n"):
    fields={line[0]:line[2:] for line in record.splitlines() if line[:2] in ("P:","V:","L:","o:")}
    if "P" in fields:
        packages.append([fields["P"],fields["V"],fields.get("L","unspecified")])
npm=read("node","-e",r"""
const fs=require('fs'),path=require('path')
const list=[]
function visit(root){
  for(const entry of fs.readdirSync(root,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue
    const f=path.join(root,entry.name)
    if(entry.isDirectory())visit(f)
    else if(entry.name==='package.json'){
      const pkg=JSON.parse(fs.readFileSync(f,'utf8'))
      if(pkg.name&&pkg.version)list.push([pkg.name,pkg.version,pkg.license||'unspecified'])
    }
  }
}
visit('/usr/local/lib/node_modules')
visit('/opt/opencode')
console.log(JSON.stringify(list))
""")
print(json.dumps({"columns":["package","version","declaredLicense"],
                  "apk":sorted(packages),"node":sorted(json.loads(npm),key=lambda item:item[0]),
                  "additional":[["Xvfb","21.1.26","see /usr/local/share/licenses/kiln/Xorg"]]},
                 sort_keys=True,separators=(",",":")))
