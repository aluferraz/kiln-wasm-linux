// Bridge one Linux virtual HCI controller and the browser GATT endpoint.
// The browser never sees a host HCI device. Each vsock frame is a little
// endian uint16 length followed by a complete H4 packet, including type.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

static void fail(const char *what) {
  perror(what);
  exit(1);
}
static void transfer(int fd, void *buf, size_t len, int tx) {
  uint8_t *p = buf;
  while (len) {
    ssize_t n = tx ? send(fd, p, len, MSG_NOSIGNAL) : read(fd, p, len);
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0)
      exit(0);
    p += n;
    len -= n;
  }
}
int main(void) {
  int sock = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (sock < 0)
    fail("Bluetooth virtual socket");
  struct {
    uint16_t family, reserved;
    uint32_t port, cid, pad;
  } addr = {AF_VSOCK, 0, 4284, 2, 0};
  if (connect(sock, (struct sockaddr *)&addr, sizeof addr))
    fail("Bluetooth host");
  int dev = open("/dev/vhci", O_RDWR | O_CLOEXEC);
  if (dev < 0)
    fail("virtual HCI");
  uint8_t buf[4096] = {0xff, 0};
  if (write(dev, buf, 2) != 2)
    fail("create controller");
  if (read(dev, buf, sizeof buf) != 4 || buf[0] != 0xff)
    fail("controller reply");
  fprintf(stderr, "Web Bluetooth hci%u\n", buf[2] + 256 * buf[3]);
  struct pollfd fds[] = {{dev, POLLIN, 0}, {sock, POLLIN, 0}};
  while (1) {
    if (poll(fds, 2, -1) < 0) {
      if (errno == EINTR)
        continue;
      fail("controller poll");
    }
    if (fds[0].revents & POLLIN) {
      int count = read(dev, buf + 2, sizeof buf - 2);
      if (count <= 0)
        fail("read HCI");
      buf[0] = count;
      buf[1] = count >> 8;
      transfer(sock, buf, count + 2, 1);
    }
    if (fds[1].revents & POLLIN) {
      uint16_t n = 0;
      transfer(sock, &n, 2, 0);
      if (n < 2 || n > sizeof buf)
        return 1;
      transfer(sock, buf, n, 0);
      if ((buf[0] != 4 && buf[0] != 2) || write(dev, buf, n) != n)
        fail("write HCI");
    }
    if ((fds[0].revents | fds[1].revents) & (POLLHUP | POLLERR | POLLNVAL))
      return 0;
  }
}
