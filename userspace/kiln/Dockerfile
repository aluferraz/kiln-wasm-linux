FROM alpine@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS base
RUN apk add --no-cache \
    bash coreutils findutils grep sed gawk diffutils patch tar gzip xz zip unzip file tree less procps-ng \
    ca-certificates curl git ripgrep fd jq fzf make tmux sqlite openssl libstdc++ \
    python3 py3-pip uv nodejs npm neovim yazi \
    bspwm sxhkd xterm xvfb xsetroot xprop xwininfo font-dejavu font-misc-misc libxtst libxcomposite libxdamage libxfixes
FROM base AS compiler
RUN apk add --no-cache build-base linux-headers libx11-dev libxtst-dev libxdamage-dev libxfixes-dev libxcomposite-dev libxext-dev
COPY desktop/bridge.c ubuntu-gui/scanout.c ubuntu-gui/compositor.c /src/
RUN cd /src && sed -i "s/WIDTH = 800, HEIGHT = 600/WIDTH = 1024, HEIGHT = 640/;s/800x600/1024x640/g" bridge.c && \
    mkdir /bin-out && cc -O2 -o /bin-out/kiln-x11 bridge.c -lX11 -lXtst -lXdamage && \
    cc -O2 -o /bin-out/kiln-scanout scanout.c -lX11 -lXdamage -lXfixes && \
    cc -O2 -o /bin-out/kiln-compositor compositor.c -lX11 -lXdamage -lXfixes -lXcomposite -lXext
RUN apk add --no-cache meson samurai pixman-dev xtrans libxfont2-dev libxkbfile-dev libxau-dev libxshmfence-dev libxcvt-dev openssl-dev xorgproto xkbcomp libxrender-dev
COPY kiln/build-x.sh /tmp/
RUN sh /tmp/build-x.sh

FROM alpine@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS runtime
# Xvfb here has no GLX or DRI. Window textures are composed by the browser.
RUN apk add --no-cache bash coreutils findutils grep sed gawk diffutils patch tar gzip xz zip unzip file tree less procps-ng \
    ca-certificates curl git ripgrep fd jq fzf make tmux sqlite openssl libstdc++ \
    python3 py3-pip uv nodejs npm pnpm typescript neovim yazi nano htop \
    bspwm sxhkd xterm xprop xwininfo font-misc-misc font-cursor-misc libxtst libxcomposite libxdamage libxfixes \
    libxfont2 pixman xkbcomp xkeyboard-config ncurses-terminfo-base shared-mime-info
RUN mkdir -p /opt/opencode && cd /opt/opencode && \
    curl -fLsS --retry 3 https://registry.npmjs.org/@opencode/cli-linux-arm64-musl/-/cli-linux-arm64-musl-2.7.0.tgz -o cli.tgz && \
    echo '5c938221b3a8734a66d79f5bdc48e8e82b9eaa776f7761194a2c13399464f662  cli.tgz' | sha256sum -c - && \
    tar xzf cli.tgz --strip-components=1 && rm cli.tgz && /opt/opencode/bin/opencode --version
RUN apk add --no-cache build-base clang cmake ninja python3-dev && \
    npm install -g --ignore-scripts --no-audit --no-fund typescript-language-server@4.3.4 pyright@1.1.408 bash-language-server@5.6.0 && \
    rm -rf /root/.npm
COPY --from=compiler /bin-out/ /usr/local/bin/
COPY --from=compiler /tmp/xorg-server-21.1.26/COPYING /usr/local/share/licenses/kiln/Xorg
