# Direct Wasm correction · 2026-12-27

Built Linux 7.1.5-kiln twice from pinned source and checked the module exports, sections, build configuration and SHA-256. Replaced the emulator with a direct Wasm kernel and Wasm BusyBox initramfs in the browser and default CLI. Moved the older container engine under container/. Built and verified the new site through the original HTTP bookmark and private HTTPS endpoint. All 8 Node tests and the Chrome integration suite passed. The comparison identified a missing-command rejection mismatch, fixed and retested. Four SDK differences remain. See evidence/wasm/ and BLOCKERS.md.

## Earlier run, superseded by the direct Wasm system

# Execution log · 2026-12-26

1. Initialized a new local main branch and separate temporary research and audit areas. Reviewed public interfaces and terms in independent sessions. Transfer reviewer approved R1–R6 and later R7–R11. Shared host limits are documented in PROVENANCE.md.
2. Provisioned pinned ARM64 container filesystems and a separate browser Wasm emulator with verified firmware and Linux image. Implemented the host SDK, guest supervisor, CLI, browser UI and automated comparison tools. Documentation and task state were consolidated during execution.
3. Diagnosed an absent /run in BusyBox. Switched to unique temporary PTY records. Added concurrent streams, signals, resize, and persistent locking. Public SDK probes exposed differences in the default directory and null status fields. Corrected these and reran the probes.
4. The release required a newer Node engine. Tested it in an offline Node 26 container. Replaced an initial adapter that ignored timeout with a strict four-case profile. Separately observed CLI timeout status 124. File helper exports were unavailable on the released SDK. Recorded this in evidence/sdk.json and tested Kiln transfers independently.
5. Diagnosed standalone browser startup with a controlled comparison against Vite and a header-free server. Scoped CSP to resolved HTML files. Confirmed query-string coverage, Linux boot and arithmetic over loopback. Verified manual IndexedDB checkpoint recovery in Chrome.
6. Measured cold and warm performance and repeated concurrent load after a Go upgrade. Verified Go modules, ran vet and npm audit. Source-mode govulncheck encountered Go language-version errors. Binary scan of the built ARM64 helper reported no known vulnerabilities. No comprehensive image vulnerability scan.
7. Reviewed Git-visible files and dependency terms, corrected Node version declaration and Linux versus host signal numbering. Added reproducible argv fuzz and bounded output checks. The project remains partial. See BLOCKERS.md and TASKS.json.

Final local run passed all 24 Node test assertions/subtests reported by the test runner, with no skipped cases. Chromium passed checkpoint and guest operation checks including restoration of a 53,510,744-byte snapshot. The standalone loopback probe confirmed shell arithmetic. No test containers remained. Differential command profile matched 4/4. SDK probes matched 13/14 with one missing reference capability.
