#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <sys/fanotify.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/sysinfo.h>
#include <sys/time.h>
#include <sys/xattr.h>
#include <time.h>
#include <unistd.h>

s64 system_info(u64 addr) {
  struct sysinfo s = {0};
  if (sysinfo(&s))
    return -errno;
  struct {
    u64 uptime, loads[3], total, free, shared, buffers, swap, swapfree;
    u16 procs;
    u8 pad[6];
    u64 high, highfree;
    u32 unit, tail;
  } result = {s.uptime,    {s.loads[0], s.loads[1], s.loads[2]},
              s.totalram,  s.freeram,
              s.sharedram, s.bufferram,
              s.totalswap, s.freeswap,
              s.procs,     {0},
              s.totalhigh, s.freehigh,
              s.mem_unit,  0};
  _Static_assert(sizeof result == 112, "sysinfo size");
  return copyout(addr, &result, sizeof result) ? 0 : -EFAULT;
}

s64 disk_info(bool by_fd, u64 src, u64 dst) {
  struct statfs s;
  char name[4096];
  if (!by_fd && !readpath(name, src))
    return -EFAULT;
  if (by_fd ? fstatfs((int)src, &s) : statfs(name, &s))
    return -errno;
  struct {
    u64 type, size, blocks, free, available, files, ffree;
    fsid_t id;
    u64 namelen, frsize, flags, pad[4];
  } result = {s.f_type,  s.f_bsize, s.f_blocks,  s.f_bfree,  s.f_bavail, s.f_files,
              s.f_ffree, s.f_fsid,  s.f_namelen, s.f_frsize, s.f_flags,  {0}};
  _Static_assert(sizeof result == 120, "statfs size");
  return copyout(dst, &result, sizeof result) ? 0 : -EFAULT;
}

s64 file_times(u64 fd, u64 src, u64 ts, int flags) {
  char path[4096];
  struct timespec times[2];
  if (src && !readpath(path, src))
    return -EFAULT;
  if (ts) {
    s64 pair[4];
    if (!copyin(pair, ts, sizeof pair))
      return -EFAULT;
    for (int i = 0; i < 2; i++) {
      if (pair[2 * i + 1] < 0 || pair[2 * i + 1] > INT32_MAX)
        return -EINVAL;
      times[i] = (struct timespec){pair[2 * i], pair[2 * i + 1]};
    }
  }
  int rc = src ? utimensat(fd, path, ts ? times : NULL, flags) : futimens(fd, ts ? times : NULL);
  return rc ? -errno : 0;
}

s64 affinity(bool write, int pid, u64 len, u64 addr) {
  u8 set[128] = {0};
  if (len < 8)
    return -EINVAL;
  if (len > sizeof set)
    len = sizeof set;
  if (write && !copyin(set, addr, len))
    return -EFAULT;
  long result = syscall(write ? SYS_sched_setaffinity : SYS_sched_getaffinity, pid, (long)len, set);
  if (result < 0)
    return -errno;
  if (write)
    return 0;
  long size = (result + 7) & ~7;
  if (size > (long)len)
    return -EINVAL;
  return copyout(addr, set, size) ? size : -EFAULT;
}

s64 xattr_get(unsigned nr, u64 src, u64 key, u64 target, u64 length) {
  char path[4096], name[4096], data[65536];
  if (nr != 10 && !readpath(path, src))
    return -EFAULT;
  if (!readpath(name, key))
    return -EFAULT;
  if (length > sizeof data)
    length = sizeof data;
  ssize_t size = nr == 8   ? getxattr(path, name, data, length)
                 : nr == 9 ? lgetxattr(path, name, data, length)
                           : fgetxattr(src, name, data, length);
  if (size < 0)
    return -errno;
  if (length && !copyout(target, data, size))
    return -EFAULT;
  return size;
}

extern int file_flags(unsigned);
static s64 checked(s64 n) { return n == -1 ? -errno : n; }

static s64 xattr_change(const u64 *x) {
  u64 nr = x[8], src = x[0], target = x[2], len = x[3];
  int flags = x[4];
  bool by_fd = nr == 7 || nr == 13 || nr == 16;
  char path[4096], key[4096], data[65536];
  if (!by_fd && !readpath(path, src))
    return -EFAULT;
  if (nr >= 11 && nr <= 13) {
    len = x[2] < sizeof data ? x[2] : sizeof data;
    ssize_t n = nr == 11   ? listxattr(path, data, len)
                : nr == 12 ? llistxattr(path, data, len)
                           : flistxattr(src, data, len);
    if (n < 0)
      return -errno;
    return len && !copyout(x[1], data, n) ? -EFAULT : n;
  }
  if (!readpath(key, x[1]))
    return -EFAULT;
  if (nr >= 14)
    return checked(nr == 14   ? removexattr(path, key)
                   : nr == 15 ? lremovexattr(path, key)
                              : fremovexattr(src, key));
  if (len > sizeof data)
    return -E2BIG;
  if (!copyin(data, target, len))
    return -EFAULT;
  return checked(nr == 5   ? setxattr(path, key, data, len, flags)
                 : nr == 6 ? lsetxattr(path, key, data, len, flags)
                           : fsetxattr(src, key, data, len, flags));
}

static s64 timer(unsigned nr, int which, u64 ptr, u64 out) {
  struct itimerval next = {0}, old = {0};
  if (nr == 103) {
    s64 t[4] = {0};
    if (ptr && !copyin(t, ptr, sizeof t))
      return -EFAULT;
    if (t[1] < 0 || t[1] >= 1000000 || t[3] < 0 || t[3] >= 1000000)
      return -EINVAL;
    next.it_interval = (struct timeval){t[0], t[1]};
    next.it_value = (struct timeval){t[2], t[3]};
    if (setitimer(which, &next, &old))
      return -errno;
    if (!out)
      return 0;
  } else {
    if (getitimer(which, &old))
      return -errno;
    out = ptr;
  }
  s64 result[] = {old.it_interval.tv_sec, old.it_interval.tv_usec, old.it_value.tv_sec,
                  old.it_value.tv_usec};
  return copyout(out, result, sizeof result) ? 0 : -EFAULT;
}

s64 system_call(const u64 *x) {
  u64 a = x[0], b = x[1], c = x[2], d = x[3], e = x[4];
  char path[4096], other[4096];
  switch (x[8]) {
  case 5 ... 7:
  case 11 ... 16:
    return xattr_change(x);
  case 39:
    return readpath(path, a) ? checked(umount2(path, b)) : -EFAULT;
  case 40: {
    char type[4096], options[4096] = {0};
    if ((a && !readpath(path, a)) || !readpath(other, b) || (c && !readpath(type, c)) ||
        (e && !readpath(options, e)))
      return -EFAULT;
    return checked(mount(a ? path : NULL, other, c ? type : NULL, d, e ? options : NULL));
  }
  case 41:
    return readpath(path, a) && readpath(other, b) ? checked(syscall(SYS_pivot_root, path, other))
                                                   : -EFAULT;
  case 51:
    return readpath(path, a) ? checked(chroot(path)) : -EFAULT;
  case 101:
  case 115: {
    if (x[8] == 101) {
      c = a;
      d = b;
      a = CLOCK_MONOTONIC;
      b = 0;
    }
    s64 req[2], rem[2] = {0};
    if (!copyin(req, c, sizeof req))
      return -EFAULT;
    if (syscall(SYS_clock_nanosleep_time64, (int)a, (int)b, req, rem) < 0) {
      int error = errno;
      if (error == EINTR && d && !(b & TIMER_ABSTIME) && !copyout(d, rem, sizeof rem))
        return -EFAULT;
      return -error;
    }
    return 0;
  }
  case 102:
  case 103:
    return timer(x[8], a, b, c);
  case 114: {
    struct timespec t;
    if (clock_getres(a, &t) < 0)
      return -errno;
    s64 result[] = {t.tv_sec, t.tv_nsec};
    return b && !copyout(b, result, sizeof result) ? -EFAULT : 0;
  }
  case 161:
  case 162:
    if (b > 64)
      return -EINVAL;
    if (!copyin(path, a, b))
      return -EFAULT;
    return checked(syscall(x[8] == 161 ? SYS_sethostname : SYS_setdomainname, path, (int)b));
  case 262:
    return checked(fanotify_init(a, file_flags(b)));
  case 263:
    if (e && !readpath(path, e))
      return -EFAULT;
    return checked(fanotify_mark(a, b, c, d, e ? path : NULL));
  case 264: {
    struct {
      u32 size, type;
      u8 bytes[128];
    } handle = {0};
    if (!readpath(path, b) || !copyin(&handle.size, c, 4))
      return -EFAULT;
    if (handle.size > sizeof handle.bytes)
      return -EINVAL;
    u64 mount_id = 0;
    int rc = syscall(SYS_name_to_handle_at, (int)a, path, &handle, &mount_id, (int)e);
    if (rc < 0) {
      int error = errno;
      if (error == EOVERFLOW && !copyout(c, &handle.size, 4))
        return -EFAULT;
      return -error;
    }
    if (handle.size > sizeof handle.bytes)
      return -EOVERFLOW;
    return copyout(c, &handle, 8 + handle.size) && copyout(d, &mount_id, (e & 0x001) ? 8 : 4)
               ? 0
               : -EFAULT;
  }
  case 428:
    return readpath(path, b) ? checked(syscall(SYS_open_tree, (int)a, path, (int)c)) : -EFAULT;
  case 429:
    if (!readpath(path, b) || !readpath(other, d))
      return -EFAULT;
    return checked(syscall(SYS_move_mount, (int)a, path, (int)c, other, (int)e));
  case 430:
    return readpath(path, a) ? checked(syscall(SYS_fsopen, path, (int)b)) : -EFAULT;
  case 431:
    if (c && !readpath(path, c))
      return -EFAULT;
    if (b == 2) {
      if (e > sizeof other)
        return -E2BIG;
      if (!copyin(other, d, e))
        return -EFAULT;
    } else if (d && !readpath(other, d))
      return -EFAULT;
    return checked(
        syscall(SYS_fsconfig, (int)a, (int)b, c ? path : NULL, d ? other : NULL, (int)e));
  case 432:
    return checked(syscall(SYS_fsmount, (int)a, (int)b, (int)c));
  case 433:
    return readpath(path, b) ? checked(syscall(SYS_fspick, (int)a, path, (int)c)) : -EFAULT;
  case 442: {
    u64 attr[4];
    if (e != sizeof attr)
      return e < sizeof attr ? -EINVAL : -E2BIG;
    if (!readpath(path, b) || !copyin(attr, d, sizeof attr))
      return -EFAULT;
    return checked(syscall(SYS_mount_setattr, (int)a, path, (int)c, attr, sizeof attr));
  }
  case 437: {
    u64 how[3];
    if (d != sizeof how)
      return d < sizeof how ? -EINVAL : -E2BIG;
    if (!readpath(path, b) || !copyin(how, c, sizeof how))
      return -EFAULT;
    if (how[0] > UINT32_MAX)
      return -EINVAL;
    how[0] = (u32)file_flags(how[0]);
    return checked(syscall(SYS_openat2, (int)a, path, how, sizeof how));
  }
  default:
    return -ENOSYS;
  }
}
