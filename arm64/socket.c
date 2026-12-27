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

#include "vector.h"
#include <time.h>

typedef struct {
  u64 name;
  u32 namelen, pad;
  u64 iov, count, control, size;
  int flags, tail;
} ArmMessage;
typedef struct {
  u64 length;
  int level, type;
} ArmControl;
_Static_assert(sizeof(ArmMessage) == 56 && sizeof(ArmControl) == 16, "AArch64 msghdr");

enum { CONTROL_MAX = 8192 };
static int control_in(struct msghdr *h, const ArmMessage *m) {
  if (m->size > CONTROL_MAX)
    return -ENOBUFS;
  if (m->size < sizeof(ArmControl))
    return -EINVAL;
  for (size_t pos = 0; pos + sizeof(ArmControl) <= m->size;) {
    ArmControl ac;
    if (!copyin(&ac, m->control + pos, sizeof ac))
      return -EFAULT;
    if (ac.length < sizeof ac || ac.length > m->size - pos)
      return -EINVAL;
    size_t n = ac.length - sizeof ac;
    struct cmsghdr *c = (void *)((u8 *)h->msg_control + h->msg_controllen);
    *c = (struct cmsghdr){CMSG_LEN(n), ac.level, ac.type};
    if (!copyin(CMSG_DATA(c), m->control + pos + sizeof ac, n))
      return -EFAULT;
    h->msg_controllen += CMSG_SPACE(n);
    pos += (ac.length + 7) & ~7ull;
  }
  return 0;
}

static int control_out(struct msghdr *h, ArmMessage *m) {
  size_t pos = 0;
  for (size_t at = 0; at + sizeof(struct cmsghdr) <= h->msg_controllen;) {
    struct cmsghdr *c = (void *)((u8 *)h->msg_control + at);
    if (c->cmsg_len < CMSG_LEN(0) || c->cmsg_len > h->msg_controllen - at)
      return -EIO;
    at += CMSG_ALIGN(c->cmsg_len);
    size_t n = c->cmsg_len - CMSG_LEN(0);
    size_t room = m->size - pos;
    size_t take = room > sizeof(ArmControl) ? room - sizeof(ArmControl) : 0;
    if (take > n)
      take = n;
    if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS) {
      take &= ~3u;
      // The wasm32 header is smaller. Close descriptors the ARM caller
      // cannot see, including those that would fit in wasm32 padding.
      for (size_t offset = take; offset + 4 <= n; offset += 4) {
        int fd;
        memcpy(&fd, CMSG_DATA(c) + offset, 4);
        close(fd);
      }
    }
    if (take < n || room < sizeof(ArmControl))
      h->msg_flags |= MSG_CTRUNC;
    if (!take && n)
      continue;
    if (room < sizeof(ArmControl))
      continue;
    ArmControl ac = {sizeof ac + take, c->cmsg_level, c->cmsg_type};
    if (!copyout(m->control + pos, &ac, sizeof ac) ||
        !copyout(m->control + pos + sizeof ac, CMSG_DATA(c), take))
      return -EFAULT;
    size_t padded = (ac.length + 7) & ~7ull;
    pos += padded < room ? padded : room;
  }
  m->size = pos;
  return 0;
}

static int message(int fd, u64 ptr, int flags, bool send, struct timespec *timeout) {
  GuestVector v;
  ArmMessage m;
  if (!copyin(&m, ptr, sizeof m))
    return -EFAULT;
  if (m.count > 1024)
    return -EMSGSIZE;
  int rc = vector_prepare(&v, m.iov, m.count, send);
  if (rc)
    return rc;
  struct sockaddr_storage addr = {0};
  _Alignas(8) u8 control[CONTROL_MAX] = {0};
  struct mmsghdr mm = {0};
  struct msghdr *h = &mm.msg_hdr;
  h->msg_iov = v.iov;
  h->msg_iovlen = v.nr;
  if (m.name) {
    if (send && (rc = address_in(&addr, m.name, m.namelen)))
      return rc;
    h->msg_name = &addr;
    h->msg_namelen = m.namelen < sizeof addr ? m.namelen : sizeof addr;
  }
  if (m.size) {
    h->msg_control = control;
    if (send) {
      if ((rc = control_in(h, &m)))
        return rc;
    } else {
      if (m.size > sizeof control)
        m.size = sizeof control;
      h->msg_controllen = m.size;
    }
  }
  if (send) {
    if (v.truncated) {
      int type;
      socklen_t len = sizeof type;
      if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &len))
        return -errno;
      if (type != SOCK_STREAM)
        return -EMSGSIZE;
    }
    return result(sendmsg(fd, h, flags));
  }
  if (!writable_range(ptr, sizeof m) || !writable_range(m.control, m.size) ||
      !writable_range(m.name, h->msg_namelen))
    return -EFAULT;
  if (timeout) {
    rc = recvmmsg(fd, &mm, 1, flags, timeout);
    if (rc <= 0)
      return rc ? -errno : -EAGAIN;
    rc = mm.msg_len;
  } else {
    rc = recvmsg(fd, h, flags);
    if (rc < 0)
      return -errno;
  }
  if (control_out(h, &m) || vector_return(&v, rc))
    return -EFAULT;
  if (m.name) {
    if (h->msg_namelen > sizeof addr ||
        !copyout(m.name, &addr, m.namelen < h->msg_namelen ? m.namelen : h->msg_namelen))
      return -EFAULT;
    m.namelen = h->msg_namelen;
  }
  m.flags = h->msg_flags;
  return copyout(ptr, &m, sizeof m) ? rc : -EFAULT;
}

// Limit resident staging to one message. Preserve the completed prefix if
// a later call fails, and switch to nonblocking after MSG_WAITFORONE.
static int messages(int fd, u64 ptr, u32 count, int flags, bool send, u64 timeptr) {
  struct timespec timeout;
  if (timeptr) {
    s64 t[2];
    if (!copyin(t, timeptr, sizeof t))
      return -EFAULT;
    if (t[0] < 0 || t[1] < 0 || t[1] >= 1000000000)
      return -EINVAL;
    timeout = (struct timespec){t[0], t[1]};
  }
  int done = 0;
  while ((u32)done < count && done < 1024) {
    if (!writable_range(ptr + sizeof(ArmMessage), 4))
      return done ? done : -EFAULT;
    int n = message(fd, ptr, flags & ~MSG_WAITFORONE, send, timeptr ? &timeout : NULL);
    if (n < 0) {
      if (!done)
        return n;
      break;
    }
    if (!copyout(ptr + sizeof(ArmMessage), &n, 4))
      return done ? done : -EFAULT;
    done++;
    ptr += 64;
    if (flags & MSG_WAITFORONE)
      flags |= MSG_DONTWAIT;
    if (timeptr && !timeout.tv_sec && !timeout.tv_nsec)
      break;
  }
  if (timeptr && !copyout(timeptr, (s64[]){timeout.tv_sec, timeout.tv_nsec}, 16))
    return -EFAULT;
  return done;
}

s64 socket_call(u64 nr, const u64 *x) {
  int fd = x[0];
  u64 b = x[1], c = x[2], d = x[3], e = x[4], f = x[5];
  struct sockaddr_storage addr = {0};
  struct sockaddr *sa = (struct sockaddr *)&addr;
  socklen_t len = 0, requested = 0;
  int err;
  switch (nr) {
  case 211:
  case 212:
    return message(fd, b, c, nr == 211, NULL);
  case 243:
  case 269:
    return messages(fd, b, c, d, nr == 269, nr == 243 ? e : 0);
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
    // The legacy AArch64 timeval is already the wasm32 time64 layout.
    if (b == SOL_SOCKET && (c == 20 || c == 21))
      c = c == 20 ? SO_RCVTIMEO : SO_SNDTIMEO;
    if (nr == 208 && b == SOL_SOCKET && (c == SO_ATTACH_FILTER || c == SO_ATTACH_REUSEPORT_CBPF)) {
      // sock_fprog contains a pointer. Classic socket filters have
      // fixed-width instructions and an ABI-specific program header.
      struct {
        u16 count;
        u8 pad[6];
        u64 insns;
      } arm;
      u64 instructions[4096];
      if (e != sizeof arm)
        return -EINVAL;
      if (!copyin(&arm, d, sizeof arm))
        return -EFAULT;
      if (arm.count > 4096)
        return -EINVAL;
      if (!copyin(instructions, arm.insns, arm.count * 8))
        return -EFAULT;
      struct {
        u16 count;
        void *insns;
      } filter = {arm.count, instructions};
      return result(setsockopt(fd, b, c, &filter, sizeof filter));
    }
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
