# Open release blockers

1. R1 remains fundamental. A Docker-hosted kernel and an emulated PC cannot supply the combined native WebAssembly kernel and ARM64 process ABI. No independent port, MMU integration or ARM64-to-Wasm translator was delivered. This is a substantial engineering gap. No access or legal prohibition on independent development was established.
2. R2–R11 have the scope gaps in the compatibility matrix. The published binary lacks the current branch's CLI command flag and file helper exports. Matching these against the unreleased interface is unverified. The reference runtime is not part of the deliverable.
3. Resource isolation is suitable for trusted local testing only. An ungraceful host exit may leave a guest or lock. Stopping the guest is the recovery boundary for a canceled buffered job. Long-duration soak, kernel and image vulnerability analysis, automated adversarial fuzzing, process-level chaos beyond child termination, and remote CI execution are incomplete. No distributed consensus service is involved.
4. The native code and browser routes do not meet a single shared performance contract. A cold Docker launch exceeded the one-second engineering objective. Reuse the Node session for repeated commands.
5. Public redistribution requires further third-party source, licensing and notice review. Session and filesystem isolation was limited. See PROVENANCE.md.

The seeded argv fuzz test covers 1,024 generated argument positions and binary input. Broader coverage-guided fuzzing is outstanding.
