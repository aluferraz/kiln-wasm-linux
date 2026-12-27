#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/sysinfo.h>
#include <sys/xattr.h>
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
