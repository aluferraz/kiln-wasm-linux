# Kiln CLI

Use Node.js 22. From the checkout, run `node cli.mjs` to start an Alpine
console with networking enabled. With the executable installed, use `kiln`
in place of `node cli.mjs`. Press **Ctrl-]** to disconnect and stop the VM.
Other control characters, including Ctrl-C in raw terminal mode, reach the guest.

```sh
node cli.mjs --distro debian --mem 512 --no-net
node cli.mjs --cwd /tmp --run 'pwd; echo hello >&2; exit 7'
node cli.mjs --timeout 5 --run 'sleep 60'
node cli.mjs --input $'pwd\nexit\n'
```

Use `--distro alpine`, `--distro debian` or `--distro none`. The last option
uses a minimal BusyBox image. Memory defaults to 256 MiB. A console receives `--input`
as literal text one second after attachment. The example uses Bash or Zsh
quoting to include Enter keystrokes.

## Commands

`--run` passes one string to the guest's `/bin/sh -c`. Quote it to keep
expansions in the guest. Use `--cwd` to set a guest working directory and
`--input` to provide standard input. Kiln writes the captured stdout and
stderr separately when the command completes and returns the guest exit
status, or 128 plus the signal number for a signaled process.

`--timeout` accepts positive seconds including fractions. It covers startup
and execution in either mode. A timeout returns **124** after cleanup.
Invalid options and launch failures return **125**. Run `node cli.mjs --help`
to list all options.

## Storage and ports

```sh
node cli.mjs --data ./state --run 'echo hello > /tmp/message'
node cli.mjs --data ./state --run 'cat /tmp/message'
node cli.mjs --mount "$PWD:/src:ro" --run 'ls /src'
node cli.mjs --forward 8080:80
```

Reuse the same `--data` path and configuration to retain guest changes.
The directory identifies and locks a persistent Docker container. Its
filesystem stays in Docker storage. Each `--mount`
shares a host directory at an absolute guest path. Omit `:ro` to allow
writes to the host. Each `--forward` maps a localhost port to a guest port,
with the host first. Both options can be repeated.

## Verification

Run `node --test test/cli.test.mjs` for isolated CLI checks. After
`npm run setup`, run `KILN_CLI_INTEGRATION=1 node --test test/cli.test.mjs`
to include guest shell execution and timeout checks.
