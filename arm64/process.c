#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <sched.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <sys/times.h>
#include <sys/wait.h>
#include <unistd.h>

extern int run_guest(CPU *cpu);
extern void execution_lock(void), execution_unlock(void);
extern void jit_after_fork(void);
extern void signals_before_fork(void), signals_after_fork(bool child);
extern void threads_after_fork(u64 child_tid);
extern int kiln_clone(int (*entry)(void *), void *, int, void *, int *);
static int child(void *ctx) {
  CPU *cpu = ctx;
  threads_after_fork(cpu->x[0] & CLONE_CHILD_CLEARTID ? cpu->x[4] : 0);
  signals_after_fork(true);
  jit_after_fork();
  cpu->excl_valid = false;
  if (cpu->x[0] & CLONE_CHILD_SETTID) {
    int tid = getpid();
    copyout(cpu->x[4], &tid, sizeof tid);
  }
  cpu->x[0] = 0;
  return run_guest(cpu);
}

// The Wasm kernel's clone ABI takes a continuation and copies the user
// memory. Resume translated code immediately after SVC in the child's copy.
s64 clone_guest(CPU *cpu) {
  unsigned flags = cpu->x[0];
  const unsigned namespaces = CLONE_NEWNS | CLONE_NEWIPC | CLONE_NEWUTS | CLONE_NEWPID |
                              CLONE_NEWNET | CLONE_NEWUSER | CLONE_NEWCGROUP;
  if ((flags & 255) != SIGCHLD ||
      (flags & ~(255 | namespaces | CLONE_PIDFD | CLONE_VM | CLONE_VFORK | CLONE_CHILD_CLEARTID |
                 CLONE_CHILD_SETTID | CLONE_PARENT_SETTID | CLONE_SETTLS)))
    return -ENOSYS;
  if ((flags & CLONE_VM) && !(flags & CLONE_VFORK))
    return -ENOSYS;
  if ((flags & CLONE_PIDFD) && (flags & CLONE_PARENT_SETTID))
    return -EINVAL;
  size_t size = 1024 * 1024;
  u8 *stack = malloc(size);
  if (!stack)
    return -ENOMEM;
  CPU saved = *cpu;
  if (cpu->x[1])
    saved.sp_el[0] = cpu->x[1];
  if (flags & CLONE_SETTLS)
    saved.tpidr[0] = cpu->x[3];
  int pidfd = -1;
  // Match signal installation's lock order. Syscalls outside the gate
  // use per-call staging buffers. Their copyout waits here too, so the
  // child's private backing and its cached frames agree at COPY time.
  signals_before_fork();
  execution_lock();
  int pid = -1, error = EIO;
  if (flush_pages()) {
    pid = kiln_clone(child, stack + size, SIGCHLD | (flags & (namespaces | CLONE_PIDFD)),
                     &saved, &pidfd);
    error = errno;
  }
  execution_unlock();
  signals_after_fork(false);
  if (pid > 0 && pidfd >= 0 && !copyout(cpu->x[2], &pidfd, 4))
    close(pidfd);
  if (pid > 0 && (flags & CLONE_PARENT_SETTID))
    copyout(cpu->x[2], &pid, sizeof pid);
  int result = pid < 0 ? -error : pid;
  free(stack);
  return result;
}
static int vector(u64 base, char **v, char *data, size_t capacity, size_t *pos) {
  for (int i = 0; i < 2048; i++) {
    u64 str;
    if (!copyin(&str, base + i * 8, 8))
      return -EFAULT;
    if (!str) {
      v[i] = NULL;
      return 0;
    }
    v[i] = data + *pos;
    for (;;) {
      if (*pos >= capacity)
        return -E2BIG;
      if (!copyin(data + *pos, str++, 1))
        return -EFAULT;
      if (!data[(*pos)++])
        break;
    }
  }
  return -E2BIG;
}
s64 exec_guest(int fd, u64 filename, u64 argv, u64 envp, int flags) {
  char path[4096];
  if (!readpath(path, filename))
    return -EFAULT;
  char *args[2048] = {0}, *env[2048] = {0};
  size_t cap = 256 * 1024, pos = 0;
  char *data = malloc(cap);
  if (!data)
    return -ENOMEM;
  int rc = argv ? vector(argv, args, data, cap, &pos) : 0;
  if (!rc && envp)
    rc = vector(envp, env, data, cap, &pos);
  if (!rc) {
    if (fd == -100 && !flags)
      execve(path, args, env);
    else
      syscall(SYS_execveat, fd, path, args, env, flags);
    rc = -errno;
  }
  free(data);
  return rc;
}

static int copy_usage(u64 dest, const struct rusage *r) {
  s64 usage[] = {r->ru_utime.tv_sec, r->ru_utime.tv_usec, r->ru_stime.tv_sec, r->ru_stime.tv_usec,
                 r->ru_maxrss,       r->ru_ixrss,         r->ru_idrss,        r->ru_isrss,
                 r->ru_minflt,       r->ru_majflt,        r->ru_nswap,        r->ru_inblock,
                 r->ru_oublock,      r->ru_msgsnd,        r->ru_msgrcv,       r->ru_nsignals,
                 r->ru_nvcsw,        r->ru_nivcsw};
  return copyout(dest, usage, sizeof usage) ? 0 : -EFAULT;
}

s64 wait_guest(int pid, u64 ptr, int flags, u64 usage) {
  struct rusage stats = {0};
  int status = 0, result = wait4(pid, &status, flags, usage ? &stats : NULL);
  if (result < 0)
    return -errno;
  if (result && ptr && !copyout(ptr, &status, 4))
    return -EFAULT;
  if (result && usage && copy_usage(usage, &stats))
    return -EFAULT;
  return result;
}

static int prctl_guest(const u64 *x) {
  int op = x[0];
  char name[16] = {0};
  int value = 0;
  switch (op) {
  case PR_SET_NAME:
    for (size_t i = 0; i < sizeof name - 1; i++) {
      if (!copyin(name + i, x[1] + i, 1))
        return -EFAULT;
      if (!name[i])
        break;
    }
    return prctl(op, name, 0, 0, 0) < 0 ? -errno : 0;
  case PR_GET_NAME:
    if (prctl(op, name, 0, 0, 0) < 0)
      return -errno;
    return copyout(x[1], name, sizeof name) ? 0 : -EFAULT;
  case PR_GET_PDEATHSIG:
  case PR_GET_CHILD_SUBREAPER:
    if (prctl(op, &value, 0, 0, 0) < 0)
      return -errno;
    return copyout(x[1], &value, sizeof value) ? 0 : -EFAULT;
  case PR_SET_PDEATHSIG:
  case PR_SET_CHILD_SUBREAPER:
  case PR_SET_NO_NEW_PRIVS:
  case PR_GET_NO_NEW_PRIVS:
  case PR_SET_DUMPABLE:
  case PR_GET_DUMPABLE:
  case PR_SET_KEEPCAPS:
  case PR_GET_KEEPCAPS:
  case PR_GET_SECCOMP:
  case PR_CAPBSET_READ:
  case PR_CAPBSET_DROP:
  case PR_SET_SECUREBITS:
  case PR_GET_SECUREBITS:
  case PR_SET_TIMERSLACK:
  case PR_GET_TIMERSLACK:
  case PR_CAP_AMBIENT:
    value = prctl(op, (long)x[1], (long)x[2], (long)x[3], (long)x[4]);
    return value < 0 ? -errno : value;
  default:
    return -EINVAL;
  }
}

s64 process_call(const u64 *x) {
  u64 a = x[0], b = x[1], c = x[2], d = x[3];
  int result;
  switch (x[8]) {
  case 90:
  case 91: {
    // capget/capset have fixed-width fields but the version selects
    // whether one or two capability records are transferred.
    u32 header[2], data[6] = {0};
    if (!copyin(header, a, sizeof header))
      return -EFAULT;
    size_t n = header[0] == 0x19980330 ? 12 : 24;
    if (x[8] == 91 && !copyin(data, b, n))
      return -EFAULT;
    result = syscall(x[8] == 90 ? SYS_capget : SYS_capset, header, b ? data : NULL);
    int error = errno;
    if (result < 0) {
      if (error == EINVAL)
        copyout(a, header, sizeof header);
      return -error;
    }
    return x[8] == 90 && b && !copyout(b, data, n) ? -EFAULT : 0;
  }
  case 95: {
    siginfo_t info = {0};
    // Raw waitid uses wasm32 kernel longs for all rusage fields.
    s32 usage[18] = {0};
    if (syscall(SYS_waitid, (int)a, (int)b, &info, (int)d, x[4] ? usage : NULL))
      return -errno;
    if (x[4] && info.si_pid) {
      s64 expanded[18];
      for (int i = 0; i < 18; i++)
        expanded[i] = usage[i];
      if (!copyout(x[4], expanded, sizeof expanded))
        return -EFAULT;
    }
    struct {
      int signo, error, code, pad, pid, uid, status, pad2;
      s64 user, system, rest[10];
    } out = {
        info.si_signo, info.si_errno, info.si_code, 0, info.si_pid, info.si_uid, info.si_status, 0,
        info.si_utime, info.si_stime, {0}};
    return c && !copyout(c, &out, sizeof out) ? -EFAULT : 0;
  }
  case 97:
    return unshare(a) < 0 ? -errno : 0;
  case 118:
  case 119: {
    int priority;
    if (!copyin(&priority, x[8] == 118 ? b : c, sizeof priority))
      return -EFAULT;
    result = x[8] == 118 ? syscall(SYS_sched_setparam, (int)a, &priority)
                         : syscall(SYS_sched_setscheduler, (int)a, (int)b, &priority);
    return result < 0 ? -errno : result;
  }
  case 121: {
    int priority;
    if (syscall(SYS_sched_getparam, (int)a, &priority) < 0)
      return -errno;
    return copyout(b, &priority, sizeof priority) ? 0 : -EFAULT;
  }
  case 127: {
    s64 period[2] = {0};
    if (syscall(SYS_sched_rr_get_interval_time64, (int)a, period) < 0)
      return -errno;
    return copyout(b, period, sizeof period) ? 0 : -EFAULT;
  }
  case 274:
  case 275: {
    // sched_attr contains only fixed-width fields and starts with its
    // own size. Stage at most the kernel's maximum of one page.
    _Alignas(8) u32 attr[1024] = {0};
    if (x[8] == 274) {
      if (!copyin(attr, b, 4))
        return -EFAULT;
      size_t bytes = attr[0] ? attr[0] : 48;
      if (bytes > sizeof attr)
        return -E2BIG;
      if (!copyin(attr, b, bytes))
        return -EFAULT;
      if (syscall(SYS_sched_setattr, (int)a, attr, (int)c) < 0) {
        int error = errno;
        if (error == E2BIG)
          copyout(b, attr, 4);
        return -error;
      }
      return 0;
    }
    if (c > sizeof attr)
      return -EINVAL;
    if (syscall(SYS_sched_getattr, (int)a, attr, (int)c, (int)d) < 0)
      return -errno;
    return copyout(b, attr, attr[0] < c ? attr[0] : c) ? 0 : -EFAULT;
  }
  case 30:
  case 31:
  case 120:
  case 125:
  case 126:
  case 140:
  case 141:
  case 143 ... 147:
  case 149:
  case 151:
  case 152:
    // Numeric slots and scalar arguments match Linux asm-generic.
    result = syscall((long)x[8], (int)a, (int)b, (int)c);
    return result < 0 ? -errno : result;
  case 148:
  case 150: {
    u32 id[3];
    if (syscall(x[8] == 148 ? SYS_getresuid : SYS_getresgid, id, id + 1, id + 2))
      return -errno;
    return copyout(a, id, 4) && copyout(b, id + 1, 4) && copyout(c, id + 2, 4) ? 0 : -EFAULT;
  }
  case 153: {
    struct tms time;
    clock_t ticks = times(&time);
    if (ticks == -1)
      return -errno;
    s64 values[] = {time.tms_utime, time.tms_stime, time.tms_cutime, time.tms_cstime};
    return a && !copyout(a, values, sizeof values) ? -EFAULT : ticks;
  }
  case 159: {
    if (a > 65536)
      return -EINVAL;
    gid_t *groups = a ? malloc(a * sizeof *groups) : NULL;
    if (a && !groups)
      return -ENOMEM;
    if (a && !copyin(groups, b, a * sizeof *groups))
      result = -EFAULT;
    else
      result = syscall(SYS_setgroups, (int)a, groups) < 0 ? -errno : 0;
    free(groups);
    return result;
  }
  case 163:
  case 164:
  case 261: {
    struct rlimit change, old;
    if (x[8] != 261) {
      d = x[8] == 163 ? b : 0;
      c = x[8] == 164 ? b : 0;
      if (!b)
        return -EFAULT;
      b = a;
      a = 0;
    }
    if (c && !copyin(&change, c, sizeof change))
      return -EFAULT;
    if (prlimit(a, b, c ? &change : NULL, d ? &old : NULL))
      return -errno;
    return d && !copyout(d, &old, sizeof old) ? -EFAULT : 0;
  }
  case 165: {
    struct rusage r = {0};
    if (getrusage(a, &r))
      return -errno;
    return copy_usage(b, &r);
  }
  case 167:
    return prctl_guest(x);
  case 168: {
    u32 cpu, node;
    if (syscall(SYS_getcpu, &cpu, &node, NULL))
      return -errno;
    return (a && !copyout(a, &cpu, 4)) || (b && !copyout(b, &node, 4)) ? -EFAULT : 0;
  }
  case 424: {
    // The udev manager wakes workers with a queued integer. AArch64
    // aligns the siginfo payload to 8 bytes, wasm32 to 4 bytes.
    siginfo_t info = {0};
    if (c) {
      struct {
        int number, error, code, pad, pid;
        u32 uid;
        u64 value;
        u8 rest[96];
      } guest;
      if (!copyin(&guest, c, sizeof guest))
        return -EFAULT;
      if (guest.code != SI_QUEUE && guest.code != SI_USER && guest.code != SI_TKILL)
        return -EOPNOTSUPP;
      info.si_signo = guest.number;
      info.si_errno = guest.error;
      info.si_code = guest.code;
      info.si_pid = guest.pid;
      info.si_uid = guest.uid;
      if (guest.code == SI_QUEUE) {
        if (guest.value > 0xffffffffULL)
          return -EOVERFLOW;
        info.si_value.sival_int = (int)guest.value;
      }
    }
    return syscall(SYS_pidfd_send_signal, (int)a, (int)b, c ? &info : NULL, (int)d) < 0 ? -errno : 0;
  }
  case 434:
  case 438:
    result = syscall(x[8] == 434 ? SYS_pidfd_open : SYS_pidfd_getfd, (int)a, (int)b, (int)c);
    return result < 0 ? -errno : result;
  case 268:
    return setns(a, b) < 0 ? -errno : 0;
  default:
    return -ENOSYS;
  }
}
