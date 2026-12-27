// Calls with descriptor, pathname or event arguments. Never forward an ARM
// pointer as a wasm32 address, even inside a variadic libc call.
#define _GNU_SOURCE
#include "vector.h"
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/file.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/select.h>
#include <sys/sendfile.h>
#include <sys/signalfd.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/timerfd.h>
#include <unistd.h>

extern int file_flags(unsigned flags);
static s64 checked(s64 n) { return n == -1 ? -errno : n; }
static int control(int fd, int cmd, u64 arg) {
  switch (cmd) {
  case F_GETFL: {
    int fl = fcntl(fd, cmd, 0);
    if (fl < 0)
      return -errno;
    return (fl & ~0740000) | (fl & O_DIRECTORY ? 040000 : 0) | (fl & O_NOFOLLOW ? 0100000 : 0) |
           (fl & O_DIRECT ? 0200000 : 0) | (fl & O_LARGEFILE ? 0400000 : 0);
  }
  case F_SETFL:
    return checked(fcntl(fd, cmd, file_flags(arg)));
  case 5 ... 7:
  case F_OFD_GETLK ... F_OFD_SETLKW: {
    struct flock lk;
    _Static_assert(sizeof lk == 32, "flock64");
    if (!copyin(&lk, arg, sizeof lk))
      return -EFAULT;
    if (cmd <= 7)
      cmd += F_GETLK - 5;
    if (fcntl(fd, cmd, &lk) < 0)
      return -errno;
    if ((cmd == F_GETLK || cmd == F_OFD_GETLK) && !copyout(arg, &lk, sizeof lk))
      return -EFAULT;
    return 0;
  }
  case F_GETFD:
  case F_SETFD:
  case F_DUPFD:
  case F_DUPFD_CLOEXEC:
  case F_GETPIPE_SZ:
  case F_SETPIPE_SZ:
  case F_GET_SEALS:
  case F_ADD_SEALS:
  case F_SETOWN:
  case F_SETSIG:
  case F_GETSIG:
    return checked(fcntl(fd, cmd, (int)arg));
  default:
    return -EINVAL;
  }
}
static s64 select_call(int n, const u64 *x) {
  if (n < 0 || n > FD_SETSIZE)
    return -EINVAL;
  size_t size = ((n + 63) / 64) * 8;
  fd_set sets[3] = {0};
  fd_set *p[3] = {0};
  for (int i = 0; i < 3; i++)
    if (x[i + 1]) {
      if (!copyin(&sets[i], x[i + 1], size))
        return -EFAULT;
      p[i] = &sets[i];
    }
  u64 mask[2] = {0};
  sigset_t set = {0};
  if (x[5] && !copyin(mask, x[5], sizeof mask))
    return -EFAULT;
  if (mask[0]) {
    if (mask[1] != 8)
      return -EINVAL;
    if (!copyin(&set, mask[0], 8))
      return -EFAULT;
  }
  s64 ts[2];
  if (x[4] && !copyin(ts, x[4], sizeof ts))
    return -EFAULT;
  long args[] = {(long)&set, 8};
  int rc =
      syscall(SYS_pselect6_time64, n, p[0], p[1], p[2], x[4] ? ts : NULL, mask[0] ? args : NULL);
  int error = errno;
  if (x[4])
    copyout(x[4], ts, sizeof ts);
  if (rc < 0)
    return -error;
  for (int i = 0; i < 3; i++)
    if (p[i] && !copyout(x[i + 1], p[i], size))
      return -EFAULT;
  return rc;
}

s64 descriptor_call(const u64 *x) {
  int a = x[0];
  u64 b = x[1], c = x[2], d = x[3], e = x[4], f = x[5];
  char path[4096], other[4096];
  sigset_t mask = {0};
  switch (x[8]) {
  case 19:
    return checked(eventfd(a, b));
  case 20:
    return checked(epoll_create1(a));
  case 21: {
    struct epoll_event event;
    _Static_assert(sizeof event == 16, "epoll_event");
    if (b != EPOLL_CTL_DEL && !copyin(&event, d, sizeof event))
      return -EFAULT;
    return checked(epoll_ctl(a, b, c, b == EPOLL_CTL_DEL ? NULL : &event));
  }
  case 22:
  case 441: {
    struct epoll_event events[1024] = {0};
    if ((int)c <= 0 || (e && f != 8))
      return -EINVAL;
    if (c > 1024)
      c = 1024;
    if (e && !copyin(&mask, e, 8))
      return -EFAULT;
    int count;
    if (x[8] == 22)
      count = epoll_pwait(a, events, c, d, e ? &mask : NULL);
    else {
      s64 ts[2];
      if (d && !copyin(ts, d, sizeof ts))
        return -EFAULT;
      count = syscall(SYS_epoll_pwait2, a, events, (int)c, d ? ts : NULL, e ? &mask : NULL, 8);
    }
    if (count < 0)
      return -errno;
    return copyout(b, events, count * sizeof events[0]) ? count : -EFAULT;
  }
  case 25:
    return control(a, b, c);
  case 26:
    return checked(inotify_init1(a));
  case 27:
    return readpath(path, b) ? checked(inotify_add_watch(a, path, c)) : -EFAULT;
  case 28:
    return checked(inotify_rm_watch(a, b));
  case 32:
    return checked(flock(a, b));
  case 45:
    return readpath(path, x[0]) ? checked(truncate(path, b)) : -EFAULT;
  case 47:
    return checked(fallocate(a, b, c, d));
  case 71: {
    off_t off;
    if (c && !copyin(&off, c, sizeof off))
      return -EFAULT;
    ssize_t n = sendfile(a, b, c ? &off : NULL, d > INT32_MAX ? INT32_MAX : d);
    if (n < 0)
      return -errno;
    return c && !copyout(c, &off, sizeof off) ? -EFAULT : n;
  }
  case 72:
    return select_call(a, x);
  case 74:
    if (c != 8)
      return -EINVAL;
    return copyin(&mask, b, 8) ? checked(signalfd(a, &mask, d)) : -EFAULT;
  case 76:
  case 285: {
    off_t in, out;
    if ((b && !copyin(&in, b, 8)) || (d && !copyin(&out, d, 8)))
      return -EFAULT;
    size_t count = e > INT32_MAX ? INT32_MAX : e;
    ssize_t n = x[8] == 76 ? splice(a, b ? &in : NULL, c, d ? &out : NULL, count, f)
                           : copy_file_range(a, b ? &in : NULL, c, d ? &out : NULL, count, f);
    if (n < 0)
      return -errno;
    return (b && !copyout(b, &in, 8)) || (d && !copyout(d, &out, 8)) ? -EFAULT : n;
  }
  case 77:
    return checked(tee(a, b, c, d));
  case 83:
    return checked(fdatasync(a));
  case 85:
    return checked(timerfd_create(a, b));
  case 86:
  case 87: {
    s64 next[4], old[4] = {0};
    if (x[8] == 86) {
      if (!copyin(next, c, sizeof next))
        return -EFAULT;
      if (syscall(SYS_timerfd_settime64, a, (int)b, next, d ? old : NULL) < 0)
        return -errno;
      if (!d)
        return 0;
    } else {
      if (syscall(SYS_timerfd_gettime64, a, old) < 0)
        return -errno;
      d = b;
    }
    return copyout(d, old, sizeof old) ? 0 : -EFAULT;
  }
  case 223:
    return -posix_fadvise(a, b, c, d);
  case 267:
    return checked(syncfs(a));
  case 276:
    return readpath(path, b) && readpath(other, d)
               ? checked(syscall(SYS_renameat2, a, path, (int)c, other, (int)e))
               : -EFAULT;
  case 279:
    return readpath(path, x[0]) ? checked(syscall(SYS_memfd_create, path, (int)b)) : -EFAULT;
  case 291: {
    struct statx st = {0};
    _Static_assert(sizeof st == 256, "statx");
    if (!readpath(path, b))
      return -EFAULT;
    if (statx(a, path, c, d, &st))
      return -errno;
    return copyout(e, &st, sizeof st) ? 0 : -EFAULT;
  }
  case 436:
    return checked(syscall(SYS_close_range, a, (int)b, (int)c));
  case 439:
    return readpath(path, b) ? checked(faccessat(a, path, c, d)) : -EFAULT;
  case 452:
    return readpath(path, b) ? checked(syscall(SYS_fchmodat2, a, path, (int)c, (int)d)) : -EFAULT;
  default:
    return -ENOSYS;
  }
}

// Linux writes an array of ifreq records. Wasm32 uses a 32-byte stride
// while AArch64 reserves 40 bytes for the largest member of the union.
s64 interface_list(int fd, u64 ptr) {
  struct {
    int length, pad;
    u64 buf;
  } arm;
  if (!copyin(&arm, ptr, sizeof arm))
    return -EFAULT;
  if (arm.length < 0)
    return -EINVAL;
  u8 records[1024][32];
  int count = arm.length / 40;
  if (count > 1024)
    count = 1024;
  struct {
    int len;
    void *data;
  } conf = {count * 32, arm.buf ? records : NULL};
  if (ioctl(fd, SIOCGIFCONF, &conf))
    return -errno;
  arm.length = conf.len / 32 * 40;
  if (arm.buf)
    for (int i = 0; i < conf.len / 32; i++) {
      u8 record[40] = {0};
      memcpy(record, records[i], 32);
      if (!copyout(arm.buf + i * 40, record, sizeof record))
        return -EFAULT;
    }
  return copyout(ptr, &arm, sizeof arm) ? 0 : -EFAULT;
}
