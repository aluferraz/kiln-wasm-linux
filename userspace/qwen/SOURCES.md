# Driver bundle sources

This bundle contains a local ARM64 musl build of [QwenLM/open-computer-use, tag cua-driver-rs-v0.33.3](https://github.com/QwenLM/open-computer-use/tree/cua-driver-rs-v0.33.3), using its unmodified Rust driver. The Apache 2.0 notice and Cua AI MIT terms are in LICENSE, NOTICE and MIT-Cua. The guest launch script is part of Kiln.

The dynamic libXi library comes from [Alpine Linux 3.24, libxi 1.8.4-r0](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.24-stable/main/libxi). See libXi-COPYING for the [X.Org 1.8.4 release](https://www.x.org/releases/individual/lib/libXi-1.8.4.tar.xz).

Cargo.lock records crates.io source checksums. The resolved Rust dependencies are listed in crates.txt. For a dependency named NAME at VERSION the original source archive is available at `https://static.crates.io/crates/NAME/NAME-VERSION.crate`. Unmodified Mozilla UniFFI sources under the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/) can be retrieved at these addresses.

- [uniffi 0.31.0](https://static.crates.io/crates/uniffi/uniffi-0.31.0.crate)
- [uniffi_core 0.31.0](https://static.crates.io/crates/uniffi_core/uniffi_core-0.31.0.crate)
- [uniffi_internal_macros 0.31.0](https://static.crates.io/crates/uniffi_internal_macros/uniffi_internal_macros-0.31.0.crate)
- [uniffi_macros 0.31.0](https://static.crates.io/crates/uniffi_macros/uniffi_macros-0.31.0.crate)
- [uniffi_meta 0.31.0](https://static.crates.io/crates/uniffi_meta/uniffi_meta-0.31.0.crate)
- [uniffi_pipeline 0.31.0](https://static.crates.io/crates/uniffi_pipeline/uniffi_pipeline-0.31.0.crate)
