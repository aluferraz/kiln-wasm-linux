#define _GNU_SOURCE
#include "vector.h"
#include <errno.h>

bool writable_range(u64 addr, size_t len) {
  if (!len)
    return true;
  if (addr >= TOP || len > TOP - addr)
    return false;
  extern void execution_lock(void), execution_unlock(void);
  execution_lock();
  for (u64 end = addr + len; addr < end; addr = DOWN(addr) + PAGE)
    if (!mem_host_ptr(NULL, addr, 1, ACC_WRITE)) {
      execution_unlock();
      return false;
    }
  execution_unlock();
  return true;
}

int vector_prepare(GuestVector *v, u64 ptr, u64 count, bool writing) {
  if (count > 1024)
    return -EINVAL;
  v->nr = v->used = 0;
  v->truncated = false;
  for (unsigned i = 0; i < count; i++) {
    u64 pair[2];
    if (!copyin(pair, ptr + i * sizeof pair, sizeof pair))
      return -EFAULT;
    size_t room = sizeof v->data - v->used;
    if (pair[1] > room)
      v->truncated = true;
    size_t n = pair[1] < room ? (size_t)pair[1] : room;
    if (!n)
      continue;
    if (writing ? !copyin(v->data + v->used, pair[0], n) : !writable_range(pair[0], n))
      return -EFAULT;
    v->base[v->nr] = pair[0];
    v->iov[v->nr++] = (struct iovec){v->data + v->used, n};
    v->used += n;
  }
  return 0;
}

int vector_return(const GuestVector *v, size_t left) {
  for (int i = 0; i < v->nr && left; i++) {
    size_t n = v->iov[i].iov_len < left ? v->iov[i].iov_len : left;
    if (!copyout(v->base[i], v->iov[i].iov_base, n))
      return -EFAULT;
    left -= n;
  }
  return 0;
}

// One kernel operation preserves pipe atomicity and lets a short read return
// without waiting for the next vector.
s64 guest_vector(int fd, u64 ptr, u64 count, bool writing, bool positional, u64 offset) {
  GuestVector v;
  int rc = vector_prepare(&v, ptr, count, writing);
  if (rc)
    return rc;
  ssize_t result;
  if (positional)
    result = writing ? pwritev(fd, v.iov, v.nr, offset) : preadv(fd, v.iov, v.nr, offset);
  else
    result = writing ? writev(fd, v.iov, v.nr) : readv(fd, v.iov, v.nr);
  if (result < 0)
    return -errno;
  if (!writing && vector_return(&v, result))
    return -EFAULT;
  return result;
}
