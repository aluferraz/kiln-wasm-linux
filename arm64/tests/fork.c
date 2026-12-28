// Exercise actual libc fork from a worker with a sleeping futex waiter,
// concurrent syscall copyout and both small and large translator allocations.
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static _Thread_local int marker;
static _Atomic int ready, done, waiting;
// Force each 4096-byte copyout to cross a guest page boundary.
static struct {
  unsigned char pad[2048], bytes[4096];
} __attribute__((aligned(4096))) output;
#define block output.bytes
static int fd;
static gid_t groups[65536];

static void *writer(void *unused) {
  unsigned seed = 42;
  while (!atomic_load(&done)) {
    seed = seed * 1664525 + 1013904223;
    if (getgroups(1 + (seed >> 16), groups) < 0 ||
        pread(fd, block, sizeof block, (seed & 1) * sizeof block) != sizeof block)
      _exit(11);
    atomic_store(&ready, 1);
  }
  return NULL;
}
static void *sleeper(void *unused) {
  atomic_store(&waiting, 1);
  while (!atomic_load(&done))
    syscall(SYS_futex, &done, 128, 0, NULL, NULL, 0);
  return NULL;
}
static void *new_thread(void *unused) {
  if (marker) _exit(12);
  marker = 101;
  return NULL;
}
static void *forker(void *unused) {
  marker = 73;
  while (!atomic_load(&ready) || !atomic_load(&waiting)) sched_yield();
  for (int i = 0; i < 10; i++) {
    pid_t pid = fork();
    if (pid < 0) { perror("fork"); _exit(13); }
    if (!pid) {
      if (marker != 73 || getpid() != syscall(SYS_gettid)) _exit(14);
      for (unsigned j = 1; j < sizeof block; j++)
        if (block[j] != block[0]) _exit(15);
      if (syscall(SYS_futex, &done, 129, 1, NULL, NULL, 0) != 0) _exit(16);
      if (getgroups(65536, groups) < 0) _exit(17);
      pthread_t child;
      if (pthread_create(&child, NULL, new_thread, NULL) ||
          pthread_join(child, NULL) || marker != 73) _exit(18);
      if (i % 2) {
        execl("/opt/arm64/bin/busybox", "busybox", "true", (char *)NULL);
        _exit(19);
      }
      _exit(0);
    }
    int status = -1;
    if (waitpid(pid, &status, 0) != pid || status) {
      fprintf(stderr, "iteration %d child status %d\n", i, status);
      _exit(20);
    }
  }
  atomic_store(&done, 1);
  syscall(SYS_futex, &done, 129, 1, NULL, NULL, 0);
  return NULL;
}
int main(void) {
  char path[] = "/tmp/kiln-fork-XXXXXX";
  fd = mkstemp(path);
  if (fd < 0 || unlink(path)) return 1;
  for (int i = 1; i <= 2; i++) {
    memset(block, i, sizeof block);
    if (write(fd, block, sizeof block) != sizeof block) return 2;
  }
  pthread_t io, sleep_thread, worker;
  if (pthread_create(&io, NULL, writer, NULL) ||
      pthread_create(&sleep_thread, NULL, sleeper, NULL) ||
      pthread_create(&worker, NULL, forker, NULL)) return 3;
  if (pthread_join(worker, NULL) || pthread_join(io, NULL) ||
      pthread_join(sleep_thread, NULL)) return 4;
  close(fd);
  puts("worker fork, staged I/O, allocator, futex, TLS, child pthread and exec passed");
  return 0;
}
