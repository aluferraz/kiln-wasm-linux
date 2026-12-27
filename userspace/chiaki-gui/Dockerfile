FROM kiln-desktop:trixie
RUN apt-get update && apt-get install -y --no-install-recommends libva-drm2 libva-x11-2 libva2 libopengl0 libasound2t64 libegl1 libgpg-error0 libgl1 libgl1-mesa-dri mesa-vulkan-drivers libvulkan1 libxkbcommon-x11-0 libxcb-cursor0 fonts-dejavu-core dbus-x11 && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 chiaki-ng /usr/local/bin/
RUN sed -i -e 's/-extension GLX/+extension GLX/' -e '/^xclock /d' -e '/^xterm /d' /usr/local/bin/desktop && echo 'chiaki-ng --opengl >"$run/chiaki.log" 2>&1 &' >> /usr/local/bin/desktop
COPY fonts.conf /etc/fonts/chiaki.conf
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig && rm -rf /var/lib/apt/lists/* && \
    touch -d @0 /usr/share/fonts/truetype/dejavu && FONTCONFIG_FILE=/etc/fonts/chiaki.conf fc-cache -f
