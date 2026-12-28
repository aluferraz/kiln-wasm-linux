FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update && apt-get install -y --no-install-recommends \
    clang-19 llvm-19 lld-19 build-essential bc flex bison libssl-dev libelf-dev \
    wabt python3 curl ca-certificates cpio xz-utils git zstd
COPY profile.c profile.sh fork.patch camera.sh camera.c sv48.c io-input.patch process.sh features.sh gpu.sh display.patch compile.sh guest-mm.c guest-mm.patch mmu.patch /
WORKDIR /linux
ENTRYPOINT ["/bin/bash","-ec","tar xzf /src.tar.gz --strip-components=1; bash /compile.sh; cp vmlinux.wasm /out/vmlinux.wasm; cp .config /out/linux.config"]
