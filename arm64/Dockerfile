FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update && apt-get install -y --no-install-recommends clang-22 lld-22 llvm-22 python3 libclang-rt-22-dev-wasm32 make curl ca-certificates
ENV PATH=/usr/lib/llvm-22/bin:$PATH
WORKDIR /musl
RUN curl -fsSL --retry 3 https://codeload.github.com/tombl/musl/tar.gz/ecd1eb4a68c81b52f8085bb8b38cb94f2502929b -o /musl.tar.gz && \
    echo "6a54d964d5af27d1ec2d69238113e87098e660f757194eefd46764521ef13e84  /musl.tar.gz" | sha256sum -c - && \
    tar -xzf /musl.tar.gz --strip-components=1 && \
    printf 'ARCH=wasm32\nprefix=/cross\nsyslibdir=/cross/lib\n' > config.mak && \
    make -j8 && make install-libs install-headers
COPY musl-fork.c /kiln-fork.c
COPY musl-fork.sh /kiln-fork.sh
RUN sh /kiln-fork.sh
WORKDIR /work
ENV REBUILD=1
ENTRYPOINT ["bash","compile.sh"]
