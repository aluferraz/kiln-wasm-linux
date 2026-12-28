FROM kiln-ubuntu:26.10 AS base
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ubuntu-desktop xvfb xauth xterm x11-apps xfonts-base x11-xserver-utils \
    jwm xfe dbus-x11 libxtst6 libxdamage1 fonts-dejavu-core fonts-ubuntu \
    mousepad sudo nano less man-db file zip unzip locales \
 && apt-get clean && rm -rf /var/lib/apt/lists/* && truncate -s0 /etc/machine-id
FROM base AS compiler
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libx11-dev libxtst-dev libxdamage-dev libxfixes-dev imagemagick
RUN magick /usr/share/backgrounds/warty-final-ubuntu.png -resize 1024x640^ -gravity center -extent 1024x640 -quality 88 /tmp/desktop.jpg
COPY desktop/bridge.c /tmp/bridge.c
RUN sed -i "s/WIDTH = 800, HEIGHT = 600/WIDTH = 1024, HEIGHT = 640/;s/800x600/1024x640/g" /tmp/bridge.c && gcc -O2 -Wall -Wextra -Werror /tmp/bridge.c -o /usr/local/bin/kiln-x11 -lX11 -lXtst -lXdamage
COPY ubuntu-gui/scanout.c /tmp/scanout.c
RUN gcc -O2 -Wall -Wextra -Werror /tmp/scanout.c -o /usr/local/bin/kiln-scanout -lX11 -lXdamage -lXfixes
RUN apt-get install -y --no-install-recommends make autoconf automake pkg-config libxft-dev libxrender-dev libxext-dev libxpm-dev libpng-dev libjpeg-dev gettext autopoint
COPY ubuntu-gui/jwm-build.sh /tmp/
RUN sh /tmp/jwm-build.sh
RUN apt-get install -y --no-install-recommends libxcomposite-dev
COPY ubuntu-gui/compositor.c /tmp/compositor.c
RUN gcc -O2 -Wall -Wextra -Werror /tmp/compositor.c -o /usr/local/bin/kiln-compositor -lX11 -lXdamage -lXfixes -lXcomposite -lXext
FROM base
COPY --from=compiler /usr/local/bin/kiln-compositor /usr/local/bin/
COPY --from=compiler /usr/local/bin/kiln-jwm /usr/local/bin/
COPY --from=compiler /tmp/jwm.tar.gz /usr/local/share/src/
COPY --from=compiler /tmp/desktop.jpg /usr/share/backgrounds/kiln.jpg
COPY --from=compiler /usr/local/bin/kiln-scanout /usr/local/bin/
COPY --from=compiler /usr/local/bin/kiln-x11 /usr/local/bin/
COPY --chmod=755 ubuntu-gui/desktop /usr/local/bin/
COPY ubuntu-gui/jwmrc /etc/kiln-jwmrc
COPY --chmod=755 ubuntu-gui/kiln-terminal /usr/local/bin/
RUN kiln-jwm -p -f /etc/kiln-jwmrc && touch -d @0 /usr/share/fonts/truetype/* /usr/share/fonts/truetype /usr/share/fonts && fc-cache -f
RUN install -d -o ubuntu -g ubuntu /home/ubuntu/Desktop /home/ubuntu/Documents /home/ubuntu/Downloads /home/ubuntu/Pictures
