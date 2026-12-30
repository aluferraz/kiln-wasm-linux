// Run after npm run kiln-os. The Linux VM has no network or user disk.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const execute=promisify(execFile)
async function shell(command,timeout=120){
  const args=['cli.mjs','--no-net','--distro','kiln-agent','--timeout',String(timeout),'--run','set -e; '+command]
  return (await execute(process.execPath,args,{timeout:(timeout+5)*1000})).stdout
}
test('Linux tools and compiler execute inside the guest',async()=>{
  const s=await shell(`
    for tool in bash git rg fd jq node npm pnpm npx tsc pip python3 uv cmake make cc clang ninja sqlite3 nvim tmux fzf yazi curl opencode; do
      command -v "$tool" >/dev/null
    done
    echo 'int main(void){return 42;}' >/tmp/main.c
    cc /tmp/main.c -o /tmp/answer
    result=0; /tmp/answer || result=$?
    echo "$result"
    python3 -c 'print(19+23)'
    node -e 'console.log(19+23)'
    echo 'select 19+23;' | sqlite3
  `)
  assert.deepEqual(s.trim().split(/\s+/),Array(4).fill('42'))
})
test('provider helper validates destinations and keeps the key out of config',async()=>{
  const s=await shell(`
    if kiln-provider http://host.test/v1 model; then exit 1; fi
    if kiln-provider https://host.test/v1 'a"bad'; then exit 1; fi
    export KILN_API_KEY=sentinel
    kiln-provider https://host.test/v1 org/model
    jq -c . /run/user/0/kiln-config/opencode/opencode.json
  `)
  assert.doesNotMatch(s,/sentinel/)
  const options=JSON.parse(s.trim().split('\n').at(-1))
  assert.equal(options.providers.kiln.settings.baseURL,'https://host.test/v1')
  assert.equal(options.model,'kiln/org/model')
})
test('the native ARM64 OpenCode CLI reports the pinned release',async()=>{
  assert.match(await shell('exec opencode --version',180),/opencode v2\.7\.0/)
})
