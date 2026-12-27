// Socket operations on the Wasm kernel's descriptors. The translator has no
// host socket imports. All networking stays within the selected guest devices.
#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static s64 result(int rc) { return rc < 0 ? -errno : rc; }

static int address_in(struct sockaddr_storage *addr, u64 va, u64 len) {
  if (len > sizeof *addr)
    return -EINVAL;
  if (!copyin(addr, va, len))
    return -EFAULT;
  return 0;
}

s64 socket_call(u64 nr, const u64 *x) {
  int fd = x[0];
  u64 b = x[1], c = x[2], d = x[3], e = x[4], f = x[5];
  struct sockaddr_storage addr = {0};
  struct sockaddr *sa = (struct sockaddr *)&addr;
  socklen_t len = 0, requested = 0;
  int err;
  switch (nr) {
  case 198:
    return result(socket(fd, b, c));
  case 199: {
    int pair[2];
    if (socketpair(fd, b, c, pair) < 0)
      return -errno;
    if (copyout(d, pair, sizeof pair))
      return 0;
    close(pair[0]);
    close(pair[1]);
    return -EFAULT;
  }
  case 200:
  case 203:
    err = address_in(&addr, b, c);
    if (err)
      return err;
    return result(nr == 200 ? bind(fd, sa, c) : connect(fd, sa, c));
  case 201:
    return result(listen(fd, b));
  case 202:
  case 242:
  case 204:
  case 205: {
    bool accept_op = nr == 202 || nr == 242;
    if (accept_op && !b)
      return result(accept4(fd, NULL, NULL, nr == 242 ? d : 0));
    if (!copyin(&requested, c, 4))
      return -EFAULT;
    len = requested < sizeof addr ? requested : sizeof addr;
    int rc = accept_op   ? accept4(fd, sa, &len, nr == 242 ? d : 0)
             : nr == 204 ? getsockname(fd, sa, &len)
                         : getpeername(fd, sa, &len);
    if (rc < 0)
      return -errno;
    if (len > sizeof addr || !copyout(c, &len, 4) ||
        !copyout(b, &addr, len < requested ? len : requested)) {
      if (accept_op)
        close(rc);
      return -EFAULT;
    }
    return rc;
  }
  case 206:
  case 207: {
    u8 data[65536];
    size_t n = c > sizeof data ? sizeof data : c;
    if (nr == 206) {
      if (e) {
        err = address_in(&addr, e, f);
        if (err)
          return err;
      }
      if (!copyin(data, b, n))
        return -EFAULT;
      return result(sendto(fd, data, n, d, e ? sa : NULL, e ? f : 0));
    }
    if (e && !copyin(&requested, f, 4))
      return -EFAULT;
    len = requested < sizeof addr ? requested : sizeof addr;
    ssize_t rc = recvfrom(fd, data, n, d, e ? sa : NULL, e ? &len : NULL);
    if (rc < 0)
      return -errno;
    if (e && (len > sizeof addr || !copyout(f, &len, 4) ||
              !copyout(e, &addr, len < requested ? len : requested)))
      return -EFAULT;
    if (!copyout(b, data, (size_t)rc < n ? (size_t)rc : n))
      return -EFAULT;
    return rc;
  }
  case 208:
  case 209: {
    u8 value[4096];
    if (nr == 208) {
      if (e > sizeof value)
        return -EINVAL;
      if (!copyin(value, d, e))
        return -EFAULT;
      return result(setsockopt(fd, b, c, value, e));
    }
    if (!copyin(&len, e, 4))
      return -EFAULT;
    if (len > sizeof value)
      len = sizeof value;
    if (getsockopt(fd, b, c, value, &len) < 0)
      return -errno;
    if (len > sizeof value || !copyout(d, value, len) || !copyout(e, &len, 4))
      return -EFAULT;
    return 0;
  }
  case 210:
    return result(shutdown(fd, b));
  default:
    return -ENOSYS;
  }
}
