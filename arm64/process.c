#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <sched.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern int run_guest(CPU *cpu);
static int child(void *ctx) {
  CPU *cpu = ctx;
  cpu->x[0] = 0;
  return run_guest(cpu);
}

// The Wasm kernel's clone ABI takes a continuation and copies the user
// memory. Resume the interpreter immediately after SVC in the child's copy.
s64 clone_guest(CPU *cpu) {
  unsigned flags = cpu->x[0];
  if ((flags & 255) != SIGCHLD ||
      (flags & ~(255 | CLONE_VM | CLONE_VFORK | CLONE_CHILD_CLEARTID | CLONE_CHILD_SETTID)))
    return -ENOSYS;
  if ((flags & CLONE_VM) && !(flags & CLONE_VFORK))
    return -ENOSYS;
  if (!flush_pages())
    return -EIO;
  size_t size = 1024 * 1024;
  u8 *stack = malloc(size);
  if (!stack)
    return -ENOMEM;
  CPU saved = *cpu;
  if (cpu->x[1])
    saved.sp_el[0] = cpu->x[1];
  int pid = clone(child, stack + size, SIGCHLD, &saved);
  int result = pid < 0 ? -errno : pid;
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
s64 exec_guest(u64 filename, u64 argv, u64 envp) {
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
    execve(path, args, env);
    rc = -errno;
  }
  free(data);
  return rc;
}

s64 wait_guest(int pid, u64 ptr, int flags, u64 usage) {
  if (usage)
    return -ENOSYS;
  int status = 0, result = waitpid(pid, &status, flags);
  if (result < 0)
    return -errno;
  if (result && ptr && !copyout(ptr, &status, 4))
    return -EFAULT;
  return result;
}
