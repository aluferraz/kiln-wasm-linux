// Build against glibc to exercise NPTL's real SIGSETXID rendezvous.
// The worker sleeps in a futex until the caller's credential change
// completes. An ignored, filtered or prematurely restarted signal hangs.
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <unistd.h>
#ifndef __GLIBC__
#error This fixture requires glibc
#endif

static _Atomic int waiting, done;
static void *worker(void *arg) {
  atomic_store(&waiting, 1);
  while (!atomic_load(&done))
    syscall(SYS_futex, &done, 128, 0, NULL, NULL, 0);
  return (void *)(unsigned long)geteuid();
}
int main(void) {
  pthread_t thread;
  void *id;
  if (pthread_create(&thread, NULL, worker, NULL)) return 1;
  while (!atomic_load(&waiting)) sched_yield();
  if (setresuid(-1, 65534, -1)) { perror("setresuid"); return 2; }
  atomic_store(&done, 1);
  syscall(SYS_futex, &done, 129, 1, NULL, NULL, 0);
  if (pthread_join(thread, &id) || (unsigned long)id != 65534 || geteuid() != 65534)
    return 3;
  puts("glibc SIGSETXID updated both threads");
  return 0;
}
