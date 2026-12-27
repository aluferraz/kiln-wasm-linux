#include "pages.h"
#include <errno.h>
#include <sys/uio.h>

// One kernel operation preserves pipe atomicity and lets a short read return
// without waiting for the next vector. Bound staging as for scalar I/O.
s64 guest_vector(int fd, u64 ptr, u64 count, bool writing) {
  enum { MAX_IOV = 1024 };
  struct iovec iov[MAX_IOV];
  u64 base[MAX_IOV];
  u8 data[65536];
  size_t used = 0;
  int nr = 0;
  if (count > MAX_IOV)
    return -EINVAL;
  for (unsigned i = 0; i < count; i++) {
    u64 v[2];
    if (!copyin(v, ptr + i * sizeof v, sizeof v))
      return -EFAULT;
    if (!v[1] || used == sizeof data)
      continue;
    size_t room = sizeof data - used;
    size_t n = v[1] < room ? (size_t)v[1] : room;
    if (writing) {
      if (!copyin(data + used, v[0], n))
        return -EFAULT;
    } else {
      // Verify writable pages before consuming any bytes from the descriptor.
      for (size_t off = 0; off < n;) {
        u64 addr = v[0] + off;
        if (!mem_host_ptr(NULL, addr, 1, ACC_WRITE))
          return -EFAULT;
        off += PAGE - addr % PAGE;
      }
    }
    base[nr] = v[0];
    iov[nr++] = (struct iovec){data + used, n};
    used += n;
  }
  ssize_t result = writing ? writev(fd, iov, nr) : readv(fd, iov, nr);
  if (result < 0)
    return -errno;
  if (!writing) {
    size_t left = (size_t)result;
    for (int i = 0; i < nr && left; i++) {
      size_t n = iov[i].iov_len < left ? iov[i].iov_len : left;
      if (!copyout(base[i], iov[i].iov_base, n))
        return -EFAULT;
      left -= n;
    }
  }
  return result;
}
