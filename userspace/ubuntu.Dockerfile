FROM ubuntu@sha256:29ac5e68db830ab61b7d77c1ffdb78c73f0631de88a5d77bf4399868f64f38dd
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus ca-certificates curl iproute2 procps && apt-get clean && rm -rf /var/lib/apt/lists/* && truncate -s0 /etc/machine-id
