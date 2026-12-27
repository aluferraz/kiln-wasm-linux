FROM debian@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends xvfb x11-apps xterm xfonts-base x11-xserver-utils xauth twm libxtst6 libxdamage1 && rm -rf /var/lib/apt/lists/*
FROM base AS compiler
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libx11-dev libxtst-dev libxdamage-dev
COPY bridge.c /tmp/bridge.c
RUN gcc -O2 -Wall -Wextra -Werror /tmp/bridge.c -o /usr/local/bin/kiln-x11 -lX11 -lXtst -lXdamage
FROM base
COPY --from=compiler /usr/local/bin/kiln-x11 /usr/local/bin/
COPY --chmod=755 desktop /usr/local/bin/
COPY twmrc /etc/kiln-twmrc
