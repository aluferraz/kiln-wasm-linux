# Linux process sessions

`vm.spawn(file, args, options)` starts a process with a dedicated controlling PTY by default. Supply `{pty:false}` for independent stdin, stdout and stderr byte streams. Use `write`, `resize(cols,rows)`, `kill(signal)`, `close()` and `ended` for terminal sessions. The pipe interface exposes Web Streams. Drain both output streams or cancel any unused stream. Output buffering is bounded and a slow consumer can stop the process.

```js
const child = await vm.spawn('sh',['-c','cat; printf note >&2'],{pty:false})
const stdout = new Response(child.stdout).text()
const stderr = new Response(child.stderr).text()
await new Response('payload').body.pipeTo(child.stdin)
console.log(await stdout, await stderr, await child.ended)
```

The local control service is a separate Linux Wasm executable. It accepts AF_VSOCK streams from the host CID on port 4279 and gives each connection a cloned supervisor. A close-on-exec pipe reports errors before startup completes. A framed duplex channel carries bytes, terminal dimensions, process group signals and wait status. Each frame begins with a little-endian type and length. The maximum payload is 65,536 bytes. Command arguments and explicit environment entries must fit in one startup frame. A program's stdout need not fit in one frame.

The Node and browser SDKs use this service for `exec` and `spawn`. The Node wrapper orders buffered exec calls. Spawn calls are independent. Commands run as guest root. Shell tabs are separate hvc devices, not a multiplexed session in this protocol. No host shell is involved. Treat the guest as trusted and use dedicated folders for any host mounts.
