#pragma once
#include "pages.h"
#include <sys/uio.h>

// Never expose an evictable ARM page to a blocking syscall.
typedef struct {
  struct iovec iov[1024];
  u64 base[1024];
  u8 data[65536];
  int nr;
  size_t used;
  bool truncated;
} GuestVector;

bool writable_range(u64 addr, size_t len);
int vector_prepare(GuestVector *, u64, u64, bool);
int vector_return(const GuestVector *, size_t);
s64 guest_vector(int fd, u64 ptr, u64 count, bool writing, bool positional, u64 offset);
