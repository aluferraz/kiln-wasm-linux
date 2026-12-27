// SPDX-License-Identifier: MIT
// A synthetic USB/IP link on virtio-vsock. The browser handles the USB
// chooser and interface claim. Linux VHCI owns each accepted URB stream.
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/socket.h>
#include <unistd.h>

struct address {
  uint16_t family, reserved;
  uint32_t port, cid;
  uint8_t padding[4];
};

static int attach(int client) {
  int fd = open("/sys/devices/platform/vhci_hcd.0/attach", O_WRONLY);
  if (fd < 0)
    return -1;
  // HS root-hub port zero, remote bus 1 / device 1, full-speed USB.
  char line[64];
  int length = snprintf(line, sizeof line, "0 %d 65537 2", client);
  int result = write(fd, line, length);
  int saved = errno;
  close(fd);
  errno = saved;
  return result == length ? 0 : -1;
}

int main(void) {
  struct address local = {AF_VSOCK, 0, 4285, UINT32_MAX, {0}};
  int server = socket(AF_VSOCK, SOCK_STREAM, 0);
  if (server < 0 || bind(server, (struct sockaddr *)&local, sizeof local) ||
      listen(server, 1)) {
    perror("kiln-usb listen");
    return 1;
  }
  for (;;) {
    struct address remote = {0};
    socklen_t size = sizeof remote;
    int client = accept(server, (struct sockaddr *)&remote, &size);
    if (client < 0) {
      if (errno == EINTR || errno == ECONNABORTED)
        continue;
      perror("kiln-usb accept");
      return 1;
    }
    if (size == sizeof remote && remote.family == AF_VSOCK && remote.cid == 2 &&
        attach(client) < 0)
      perror("kiln-usb attach");
    // sockfd_lookup in vhci_hcd holds the kernel reference after attach.
    close(client);
  }
}
