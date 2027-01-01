#define _GNU_SOURCE
#include "pages.h"
#include "vector.h"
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
extern s64 exec_guest(int, u64, u64, u64, int);
extern s64 wait_guest(int, u64, int, u64);
extern s64 interface_list(int, u64);
extern s64 descriptor_call(const u64 *);
int file_flags(unsigned flags) {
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
u64 checkpoint_hint = 0x100000000ULL;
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
// Linux AArch64 UAPI constants; the host wasm32 libc has no mmap.
enum {
  A64_MAP_TYPE = 15,
  A64_MAP_PRIVATE = 2,
  A64_MAP_FIXED = 16,
  A64_MAP_ANONYMOUS = 32,
  A64_MAP_FIXED_NOREPLACE = 0x100000
};
static s64 map_memory(u64 addr, u64 len, unsigned prot, unsigned flags, int fd, u64 off) {
  // Large inaccessible private mappings reserve address space only.
  bool sparse = len >= (16ULL << 20) && !prot &&
      (flags & (A64_MAP_ANONYMOUS | A64_MAP_TYPE)) == (A64_MAP_ANONYMOUS | A64_MAP_PRIVATE);
  if (!len || len > (sparse ? (2ULL << 40) : (2ULL << 30)) || off % PAGE)
    return -EINVAL;
  bool shared=(flags & A64_MAP_TYPE)==1 || (flags & A64_MAP_TYPE)==3;
  if(!shared && (flags & A64_MAP_TYPE)!=A64_MAP_PRIVATE)return -EINVAL;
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
      addr = find_gap(checkpoint_hint, len);
    else
      addr = DOWN(addr);
    if (!addr)
      return -ENOMEM;
    if (addr >= checkpoint_hint && addr - checkpoint_hint < 512 * 1024 * 1024)
      checkpoint_hint = addr + UP(len) + PAGE;
  }
  if(sparse)return reserve_pages(addr,len)?(s64)addr:-ENOMEM;
  if(shared){
    int result=shared_pages(addr,len,prot,(flags&A64_MAP_ANONYMOUS)?-1:fd,off);
    return result?result:(s64)addr;
  }
#ifdef __wasm__
  if (!(flags & A64_MAP_ANONYMOUS) && private_file_pages(addr,len,prot,fd,off))
    return (s64)addr;
#endif
  if (!map_pages(addr, len, R | W | ((flags & A64_MAP_ANONYMOUS) ? ANON_PAGE : 0)))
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
extern s64 system_call(const u64 *);
extern s64 process_call(const u64 *);
extern s64 signal_call(CPU *);
extern void deliver_signals(CPU *);
extern s64 thread_call(CPU *);
#include "camera.inc"

static s64 syscall_guest(CPU *cpu) {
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
  case 198 ... 212:
  case 242:
  case 243:
  case 269:
    return socket_call(x[8], x);
  case 17:
    if (!getcwd(buf, b > sizeof buf ? sizeof buf : b))
      return -errno;
    return copyout(a, buf, strlen(buf) + 1) ? (s64)strlen(buf) + 1 : -EFAULT;
  case 23:
    return checked(dup(a));
  case 24:
    return checked(dup3(a, b, c));
  case 19 ... 22:
  case 25 ... 28:
  case 32:
  case 45:
  case 47:
  case 71:
  case 72:
  case 74:
  case 76:
  case 77:
  case 83:
  case 85 ... 87:
  case 223:
  case 267:
  case 276:
  case 279:
  case 285:
  case 291:
  case 436:
  case 439:
  case 441:
  case 452:
    return descriptor_call(x);
  case 29:
    b = (u32)b;
    // Legacy VT ioctls share 'V' with V4L2. The Linux VT structures
    // contain only bytes and shorts on both AArch64 and wasm32.
    if (b == 0x5600 || b == 0x5601 || b == 0x5603 || b == 0x4b3b ||
        b == 0x4b44 || b == 0x4b50) {
      // VT_OPENQRY, VT_GETMODE, VT_GETSTATE, KDGETMODE, KDGKBMODE, KDGKBMUTE.
      size_t bytes = b == 0x5601 ? 8 : b == 0x5603 ? 6 : 4;
      memset(buf, 0, bytes);
      if (ioctl(a, b, buf) < 0)
        return -errno;
      return output(c, buf, bytes);
    }
    if (b == 0x5602) // VT_SETMODE
      return copyin(buf, c, 8) ? checked(ioctl(a, b, buf)) : -EFAULT;
    // VT_RELDISP, VT_ACTIVATE, VT_WAITACTIVE, VT_DISALLOCATE and
    // KDSETMODE, KDSKBMODE, KDSKBMUTE take a scalar argument.
    if ((b >= 0x5605 && b <= 0x5608) || b == 0x4b3a || b == 0x4b45 || b == 0x4b51)
      return checked(ioctl(a, b, (int)c));
    if (((b >> 8) & 255) == 'V')
      return camera_ioctl(a,b,c);
    if (b == FIOCLEX || b == FIONCLEX || b == TIOCSCTTY || b == TIOCNOTTY || b == TCFLSH ||
        b == TCXONC)
      return checked(ioctl(a, b, (int)c));
    if (b == TIOCGPTPEER)
      return checked(ioctl(a, b, file_flags(c)));
    if (b == TIOCGPTN || b == TIOCGPTLCK || b == TIOCGSID || b == TIOCOUTQ ||
        b == _IOR('T', 207, unsigned)) {
      u32 value = 0;
      if (ioctl(a, b, &value) < 0)
        return -errno;
      return output(c, &value, sizeof value);
    }
    if (b == TIOCSPTLCK)
      return copyin(buf, c, 4) ? checked(ioctl(a, b, buf)) : -EFAULT;
    if (b == SIOCGIFCONF)
      return interface_list(a, c);
    // ifreq's common name, address and scalar members have identical
    // offsets. Exclude requests that use nested pointers or struct ifmap.
    if (b == SIOCGIFNAME || (b >= SIOCGIFFLAGS && b <= SIOCSIFMETRIC) || b == SIOCGIFMTU ||
        b == SIOCSIFMTU || b == SIOCSIFNAME || b == SIOCSIFHWADDR || b == SIOCGIFHWADDR ||
        b == SIOCGIFINDEX || b == SIOCGIFTXQLEN || b == SIOCSIFTXQLEN || b == _IOW('T', 202, int) ||
        b == _IOR('T', 210, unsigned)) {
      if (!copyin(buf, c, 32))
        return -EFAULT;
      if (ioctl(a, b, buf) < 0)
        return -errno;
      return output(c, buf, 32);
    }
    // Linux termios2 includes input and output baud rates. Legacy
    // TCGETS omits those fields, confusing systemd's console probe.
    if ((u32)b == 0x802c542a) {
      memset(buf, 0, 44);
      if (ioctl(a, (int)b, buf) < 0)
        return -errno;
      return output(c, buf, 44);
    }
    if ((u32)b >= 0x402c542b && (u32)b <= 0x402c542d)
      return copyin(buf, c, 44) ? checked(ioctl(a, (int)b, buf)) : -EFAULT;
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
    return readpath(path, b) ? checked(fchmodat(a, path, c, 0)) : -EFAULT;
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
    return guest_vector(a, b, c, x[8] == 66, false, 0);
  case 69:
  case 70:
    return guest_vector(a, b, c, x[8] == 70, true, d);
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
    s64 ts[2];
    if (c && !copyin(ts, c, sizeof ts))
      return -EFAULT;
    if (d && e != 8)
      return -EINVAL;
    u64 mask;
    if (d && !copyin(&mask, d, sizeof mask))
      return -EFAULT;
    int n = syscall(SYS_ppoll_time64, fds, (int)b, c ? ts : NULL, d ? &mask : NULL, 8);
    int error = errno;
    if (c && (n >= 0 || error == EINTR))
      copyout(c, ts, sizeof ts);
    if (n < 0)
      return -error;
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
  case 96:
  case 98:
  case 178:
    return thread_call(cpu);
  case 5 ... 7:
  case 11 ... 16:
  case 39 ... 41:
  case 51:
  case 101 ... 103:
  case 114:
  case 115:
  case 161:
  case 162:
  case 262:
  case 263:
  case 264:
  case 428 ... 433:
  case 442:
  case 437:
    return system_call(x);
  case 113:
  case 169: {
    if (x[8] == 169) {
      if (b && !copyout(b, (u32[]){0, 0}, 8))
        return -EFAULT;
      if (!a)
        return 0;
    }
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
  case 130 ... 137:
  case 139:
    return signal_call(cpu);
  case 158: {
    if (!a)
      return checked(getgroups(0, NULL));
    if ((int)a < 0)
      return -EINVAL;
    size_t count = a > 65536 ? 65536 : a;
    gid_t *groups = malloc(count * sizeof *groups);
    if (!groups)
      return -ENOMEM;
    int n = getgroups(count, groups);
    int result = n < 0 ? -errno : copyout(b, groups, n * sizeof *groups) ? n : -EFAULT;
    free(groups);
    return result;
  }
  case 90:
  case 91:
  case 95:
  case 97:
  case 30:
  case 31:
  case 118 ... 121:
  case 127:
  case 274:
  case 275:
  case 125:
  case 126:
  case 140:
  case 141:
  case 143 ... 153:
  case 159:
  case 163 ... 165:
  case 167:
  case 168:
  case 261:
  case 268:
  case 424:
  case 434:
  case 438:
    return process_call(x);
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
    if (UP(a) > UP(program_brk) && !map_pages(UP(program_brk), UP(a) - UP(program_brk), R | W | ANON_PAGE))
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
    if ((a & CLONE_VM) && !(a & CLONE_VFORK))
      return thread_call(cpu);
    return clone_guest(cpu);
  case 221:
    return exec_guest(AT_FDCWD, a, b, c, 0);
  case 281:
    return exec_guest(a, b, c, d, e);
  case 260:
    return wait_guest(a, b, c, d);
  case 215:
    return unmap_pages(a, b);
  case 222:
    return map_memory(a, b, c, d, e, f);
  case 233:
    return advise_pages(a,b,c);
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

s64 dispatch(CPU *cpu) {
  extern void execution_lock(void), execution_unlock(void);
  unsigned nr = cpu->x[8];
  bool mapping = nr == 214 || nr == 215 || nr == 222 || nr == 226 || nr == 233;
  if (mapping)
    execution_lock();
  cpu->x[0] = syscall_guest(cpu);
  if (mapping)
    execution_unlock();
  deliver_signals(cpu);
  return cpu->x[0];
}
