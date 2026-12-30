FROM kiln-ubuntu:26.10 AS base
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    lomiri lomiri-schemas lomiri-filemanager-app lomiri-calculator-app lomiri-terminal-app \
    libqt5gui5-gles libqt5quick5-gles libqt5svg5 suru-icon-theme fonts-ubuntu fonts-dejavu-core \
    mir-platform-graphics-x mir-platform-rendering-egl-generic mir-platform-graphics-virtual \
    libgl1-mesa-dri xvfb dbus-daemon dbus-x11 libxtst6 libxdamage1 libxfixes3 \
    qtwayland5 xkb-data fontconfig \
 && apt-get clean && rm -rf /var/lib/apt/lists/* && truncate -s0 /etc/machine-id
