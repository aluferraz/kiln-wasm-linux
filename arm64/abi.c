#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern u64 initial_brk, program_brk;
extern s64 socket_call(u64, const u64 *);
extern s64 disk_info(bool, u64, u64);
extern s64 system_info(u64);
extern s64 affinity(bool, int, u64, u64);
extern s64 file_times(u64, u64, u64, int);
extern s64 xattr_get(unsigned, u64, u64, u64, u64);
extern s64 clone_guest(CPU *);
extern s64 exec_guest(u64, u64, u64);
extern s64 wait_guest(int, u64, int, u64);
static int file_flags(unsigned flags) {
  int out = flags & ~0740000;
  if (flags & 040000)
    out |= O_DIRECTORY;
  if (flags & 0100000)
    out |= O_NOFOLLOW;
  if (flags & 0200000)
    out |= O_DIRECT;
  if (flags & 0400000)
    out |= O_LARGEFILE;
  return out;
}
extern const char *executable;
static u64 hint = 0x100000000ULL;
static s64 checked(s64 result) { return result == -1 ? -errno : result; }
static s64 output(u64 addr, const void *buf, size_t len) {
  return copyout(addr, buf, len) ? 0 : -EFAULT;
}

static s64 stream(int fd, u64 ptr, u64 len, bool write_op) {
  u8 buf[65536];
  size_t n = len > sizeof buf ? sizeof buf : len;
  if (write_op) {
    if (!copyin(buf, ptr, n))
      return -EFAULT;
    return checked(write(fd, buf, n));
  }
  ssize_t got = read(fd, buf, n);
  if (got < 0)
    return -errno;
  return copyout(ptr, buf, got) ? got : -EFAULT;
}
extern s64 guest_vector(int, u64, u64, bool);
// Linux AArch64 UAPI constants; the host wasm32 libc has no mmap.
enum {
  A64_MAP_TYPE = 15,
  A64_MAP_PRIVATE = 2,
  A64_MAP_FIXED = 16,
  A64_MAP_ANONYMOUS = 32,
  A64_MAP_FIXED_NOREPLACE = 0x100000
};
static s64 map_memory(u64 addr, u64 len, unsigned prot, unsigned flags, int fd, u64 off) {
  if (!len || len > 512 * 1024 * 1024 || off % PAGE)
    return -EINVAL;
  // This guest has no coherent shared mapping back end. Fail explicitly
  // rather than accepting writes that can never reach the underlying file.
  if ((flags & A64_MAP_TYPE) != A64_MAP_PRIVATE)
    return -EOPNOTSUPP;
  if (!(flags & A64_MAP_ANONYMOUS)) {
    int mode = fcntl(fd, F_GETFL);
    if (mode < 0)
      return -errno;
    if ((mode & O_ACCMODE) == O_WRONLY)
      return -EACCES;
    struct stat st;
    if (fstat(fd, &st) < 0)
      return -errno;
    if (!S_ISREG(st.st_mode))
      return -ENODEV;
    if (off > INT64_MAX - len)
      return -EOVERFLOW;
  }
  if (flags & A64_MAP_FIXED_NOREPLACE) {
    if (!addr || addr % PAGE)
      return -EINVAL;
    if (find_gap(addr, len) != addr)
      return -EEXIST;
  } else if (flags & A64_MAP_FIXED) {
    if (unmap_pages(addr, len))
      return -EINVAL;
  } else {
    if (!addr || find_gap(DOWN(addr), len) != DOWN(addr) || !DOWN(addr))
      addr = find_gap(hint, len);
    else
      addr = DOWN(addr);
    if (!addr)
      return -ENOMEM;
    if (addr >= hint && addr - hint < 512 * 1024 * 1024)
      hint = addr + UP(len) + PAGE;
  }
  if (!map_pages(addr, len, R | W))
    return -ENOMEM;
  if (!(flags & 32)) {
    u8 buf[32768];
    for (u64 pos = 0; pos < len;) {
      ssize_t n = pread(fd, buf, len - pos > sizeof buf ? sizeof buf : len - pos, off + pos);
      if (n < 0) {
        int e = errno;
        unmap_pages(addr, len);
        return -e;
      }
      if (!n)
        break;
      if (!copyout(addr + pos, buf, n))
        return -ENOMEM;
      pos += n;
    }
  }
  return protect_pages(addr, len, prot) ? (s64)addr : -ENOMEM;
}
static s64 stat_result(u64 ptr, struct stat *s) {
  struct {
    u64 dev, ino;
    u32 mode, nlink, uid, gid;
    u64 rdev, pad;
    s64 size;
    u32 blksize, pad2;
    s64 blocks, at, an, mt, mn, ct, cn, reserved;
  } out = {s->st_dev,
           s->st_ino,
           s->st_mode,
           s->st_nlink,
           s->st_uid,
           s->st_gid,
           s->st_rdev,
           0,
           s->st_size,
           s->st_blksize,
           0,
           s->st_blocks,
           s->st_atim.tv_sec,
           s->st_atim.tv_nsec,
           s->st_mtim.tv_sec,
           s->st_mtim.tv_nsec,
           s->st_ctim.tv_sec,
           s->st_ctim.tv_nsec,
           0};
  _Static_assert(sizeof out == 128, "stat ABI");
  return output(ptr, &out, sizeof out);
}
s64 dispatch(CPU *cpu) {
  u64 *x = cpu->x, a = x[0], b = x[1], c = x[2], d = x[3], e = x[4], f = x[5];
  char path[4096], buf[4096];
  struct stat st;
  switch (x[8]) {
  case 8:
  case 9:
  case 10:
    return xattr_get(x[8], a, b, c, d);
  case 43:
  case 44:
    return disk_info(x[8] == 44, a, b);
  case 88:
    return file_times(a, b, c, d);
  case 122:
  case 123:
    return affinity(x[8] == 122, a, b, c);
  case 179:
    return system_info(a);
  case 198 ... 210:
  case 242:
    return socket_call(x[8], x);
  case 17:
    if (!getcwd(buf, b > sizeof buf ? sizeof buf : b))
      return -errno;
    return copyout(a, buf, strlen(buf) + 1) ? (s64)strlen(buf) + 1 : -EFAULT;
  case 23:
    return checked(dup(a));
  case 24:
    return checked(dup3(a, b, c));
  case 25:
    if (b == F_GETFD || b == F_GETFL || b == F_SETFD || b == F_SETFL || b == F_DUPFD ||
        b == F_DUPFD_CLOEXEC)
      return checked(fcntl(a, b, (int)c));
    return -EINVAL;
  case 29:
    if (b == TCSETS || b == TCSETSW || b == TCSETSF || b == TIOCSWINSZ || b == TIOCSPGRP ||
        b == FIONBIO) {
      if (!copyin(buf, c, b == TIOCSWINSZ ? 8 : b == TIOCSPGRP || b == FIONBIO ? 4 : 36))
        return -EFAULT;
      return checked(ioctl(a, b, buf));
    }
    if (b == TIOCGPGRP) {
      int pg = tcgetpgrp(a);
      return pg < 0 ? -errno : output(c, &pg, sizeof pg);
    }
    if (b != TIOCGWINSZ && b != TCGETS && b != FIONREAD)
      return -ENOTTY;
    memset(buf, 0, sizeof buf);
    if (ioctl(a, b, buf) < 0)
      return -errno;
    return output(c, buf, b == TIOCGWINSZ ? 8 : b == FIONREAD ? 4 : 36);
  case 33:
    return readpath(path, b) ? checked(mknodat(a, path, c, d)) : -EFAULT;
  case 36:
    return readpath(path, a) && readpath(buf, c) ? checked(symlinkat(path, b, buf)) : -EFAULT;
  case 37:
    return readpath(path, b) && readpath(buf, d) ? checked(linkat(a, path, c, buf, e)) : -EFAULT;
  case 38:
    return readpath(path, b) && readpath(buf, d) ? checked(renameat(a, path, c, buf)) : -EFAULT;
  case 46:
    return checked(ftruncate(a, b));
  case 53:
    return readpath(path, b) ? checked(fchmodat(a, path, c, d)) : -EFAULT;
  case 54:
    return readpath(path, b) ? checked(fchownat(a, path, c, d, e)) : -EFAULT;
  case 55:
    return checked(fchown(a, b, c));
  case 34:
    return readpath(path, b) ? checked(mkdirat(a, path, c)) : -EFAULT;
  case 35:
    return readpath(path, b) ? checked(unlinkat(a, path, c)) : -EFAULT;
  case 48:
    return readpath(path, b) ? checked(faccessat(a, path, c, 0)) : -EFAULT;
  case 49:
    return readpath(path, a) ? checked(chdir(path)) : -EFAULT;
  case 50:
    return checked(fchdir(a));
  case 52:
    return checked(fchmod(a, b));
  case 56:
    return readpath(path, b) ? checked(openat(a, path, file_flags(c), (mode_t)d)) : -EFAULT;
  case 57:
    return checked(close(a));
  case 59: {
    int p[2];
    if (pipe2(p, b) < 0)
      return -errno;
    if (copyout(a, p, sizeof p))
      return 0;
    close(p[0]);
    close(p[1]);
    return -EFAULT;
  }
  case 61: {
    long n = syscall(SYS_getdents64, (int)a, buf, c > sizeof buf ? sizeof buf : (size_t)c);
    if (n < 0)
      return -errno;
    return copyout(b, buf, n) ? n : -EFAULT;
  }
  case 62:
    return checked(lseek(a, b, c));
  case 63:
  case 64:
    return stream(a, b, c, x[8] == 64);
  case 65:
  case 66:
    return guest_vector(a, b, c, x[8] == 66);
  case 67: {
    ssize_t n = pread(a, buf, c > sizeof buf ? sizeof buf : c, d);
    if (n < 0)
      return -errno;
    return copyout(b, buf, n) ? n : -EFAULT;
  }
  case 68: {
    size_t n = c > sizeof buf ? sizeof buf : c;
    if (!copyin(buf, b, n))
      return -EFAULT;
    return checked(pwrite(a, buf, n, d));
  }
  case 73: {
    struct pollfd fds[1024];
    if (b > 1024)
      return -EINVAL;
    size_t bytes = b * sizeof(*fds);
    if (!copyin(fds, a, bytes))
      return -EFAULT;
    struct timespec ts;
    if (c) {
      s64 t[2];
      if (!copyin(t, c, 16))
        return -EFAULT;
      if (t[1] < 0 || t[1] >= 1000000000)
        return -EINVAL;
      ts = (struct timespec){t[0], t[1]};
    }
    sigset_t mask = {0};
    if (d && (e != 8 || !copyin(&mask, d, 8)))
      return -EINVAL;
    int n = ppoll(fds, b, c ? &ts : NULL, d ? &mask : NULL);
    if (n < 0)
      return -errno;
    return copyout(a, fds, bytes) ? n : -EFAULT;
  }
  case 78: {
    if (!readpath(path, b))
      return -EFAULT;
    size_t size = d > sizeof buf ? sizeof buf : d;
    ssize_t n;
    if (!strcmp(path, "/proc/self/exe")) {
      n = strlen(executable) < size ? strlen(executable) : size;
      memcpy(buf, executable, n);
    } else
      n = readlinkat(a, path, buf, size);
    if (n < 0)
      return -errno;
    return copyout(c, buf, n) ? n : -EFAULT;
  }
  case 79:
    if (!readpath(path, b))
      return -EFAULT;
    if (fstatat(a, path, &st, d) < 0)
      return -errno;
    return stat_result(c, &st);
  case 80:
    if (fstat(a, &st) < 0)
      return -errno;
    return stat_result(b, &st);
  case 81:
    sync();
    return 0;
  case 82:
    return checked(fsync(a));
  case 93:
  case 94:
    _exit(a & 255);
  case 96:
    return getpid();
  case 101: {
    s64 t[2];
    if (!copyin(t, a, 16))
      return -EFAULT;
    struct timespec req = {t[0], t[1]};
    return checked(nanosleep(&req, NULL));
  }
  case 113:
  case 169: {
    struct timespec t;
    if (clock_gettime(x[8] == 113 ? (int)a : CLOCK_REALTIME, &t) < 0)
      return -errno;
    s64 v[] = {t.tv_sec, x[8] == 113 ? t.tv_nsec : t.tv_nsec / 1000};
    return output(x[8] == 113 ? b : a, v, 16);
  }
  case 124:
    return checked(sched_yield());
  case 129:
    return checked(kill(a, b));
  case 134: {
    struct sigaction act = {0}, old = {0};
    u64 ka[4] = {0};
    if (d != 8)
      return -EINVAL;
    if (b) {
      if (!copyin(ka, b, sizeof ka))
        return -EFAULT;
      // Only the two kernel dispositions are directly representable.
      if (ka[0] > 1)
        return -ENOTSUP;
      act.sa_handler = ka[0] ? SIG_IGN : SIG_DFL;
      act.sa_flags = (int)ka[1] & ~0x04000000;
      memcpy(&act.sa_mask, ka + 3, 8);
    }
    if (sigaction(a, b ? &act : NULL, &old) < 0)
      return -errno;
    if (!c)
      return 0;
    ka[0] = old.sa_handler == SIG_IGN;
    ka[1] = old.sa_flags & ~0x04000000u;
    ka[2] = 0;
    memcpy(ka + 3, &old.sa_mask, 8);
    return output(c, ka, sizeof ka);
  }
  case 135: {
    sigset_t set = {0}, old = {0};
    if (d != 8)
      return -EINVAL;
    if (b && !copyin(&set, b, 8))
      return -EFAULT;
    if (sigprocmask(a, b ? &set : NULL, &old) < 0)
      return -errno;
    return c ? output(c, &old, 8) : 0;
  }
  case 158: {
    if (!a)
      return checked(getgroups(0, NULL));
    if (a > 1024)
      return -EINVAL;
    gid_t groups[1024];
    int n = getgroups(a, groups);
    if (n < 0)
      return -errno;
    return copyout(b, groups, n * sizeof(gid_t)) ? n : -EFAULT;
  }
  case 261: {
    if (a && a != (u64)getpid())
      return -ENOSYS;
    struct rlimit lim;
    if (getrlimit(b, &lim) < 0)
      return -errno;
    if (c) {
      struct rlimit change;
      if (!copyin(&change, c, sizeof change))
        return -EFAULT;
      if (setrlimit(b, &change) < 0)
        return -errno;
    }
    return d ? output(d, &lim, sizeof lim) : 0;
  }
  case 160: {
    struct utsname name;
    if (uname(&name))
      return -errno;
    strcpy(name.machine, "aarch64");
    return output(a, &name, sizeof name);
  }
  case 166:
    return umask(a);
  case 172:
  case 178:
    return getpid();
  case 173:
    return getppid();
  case 174:
    return getuid();
  case 175:
    return geteuid();
  case 176:
    return getgid();
  case 177:
    return getegid();
  case 214:
    if (a < initial_brk || a - initial_brk > 256 * 1024 * 1024)
      return program_brk;
    if (UP(a) > UP(program_brk) && !map_pages(UP(program_brk), UP(a) - UP(program_brk), R | W))
      return program_brk;
    if (UP(a) < UP(program_brk))
      unmap_pages(UP(a), UP(program_brk) - UP(a));
    return program_brk = a;
  case 154:
    return checked(setpgid(a, b));
  case 155:
    return checked(getpgid(a));
  case 156:
    return checked(getsid(a));
  case 157:
    return checked(setsid());
  case 220:
    return clone_guest(cpu);
  case 221:
    return exec_guest(a, b, c);
  case 260:
    return wait_guest(a, b, c, d);
  case 215:
    return unmap_pages(a, b);
  case 222:
    return map_memory(a, b, c, d, e, f);
  case 226:
    return protect_pages(a, b, c) ? 0 : -ENOMEM;
  case 278: {
    ssize_t n = getrandom(buf, b > sizeof buf ? sizeof buf : b, c);
    if (n < 0)
      return -errno;
    return copyout(a, buf, n) ? n : -EFAULT;
  }
  default:
    return -ENOSYS;
  }
}
