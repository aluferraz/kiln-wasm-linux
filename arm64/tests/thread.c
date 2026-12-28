#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdatomic.h>
#include <stdint.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <sys/wait.h>

// Keep evicting dirty pages without voluntary yields. A worker that
// immediately retakes the execution gate can otherwise starve clone().
static volatile unsigned char pages[384][4096];
static _Atomic int started, stop;
static void *writer(void *unused){
  do {
    for(unsigned i=0;i<384;i++)pages[i][0]++;
    atomic_store(&started,1);
  } while(!atomic_load(&stop));
  return NULL;
}
static int check_clone(void){
  pthread_t t;
  if(pthread_create(&t,NULL,writer,NULL))return 1;
  while(!atomic_load(&started))sched_yield();
  for(int i=0;i<8;i++){
    long pid=syscall(SYS_clone,SIGCHLD,0,0,0,0);
    if(!pid){
      // A snapshot of this ascending writer is a prefix of the new
      // value followed by a suffix of the previous value (mod 256).
      unsigned char first=pages[0][0];
      int suffix=0;
      for(unsigned j=1;j<384;j++){
        if(pages[j][0]!=first)suffix=1;
        if(pages[j][0]!=(unsigned char)(first-suffix))_exit(1);
      }
      pages[383][0]+=5;
      _exit(0);
    }
    int status;
    if(pid<0||waitpid(pid,&status,0)!=pid||status)return 1;
  }
  atomic_store(&stop,1);
  if(pthread_join(t,NULL))return 1;
  for(unsigned i=1;i<384;i++)if(pages[i][0]!=pages[0][0])return 1;
  return 0;
}

static _Atomic int total;
static _Thread_local int value;
static pthread_mutex_t mutex=PTHREAD_MUTEX_INITIALIZER;
static int protected;
// musl broadcasts requeue all but the first waiter onto the mutex.
static pthread_cond_t ready = PTHREAD_COND_INITIALIZER;
static pthread_cond_t start = PTHREAD_COND_INITIALIZER;
static int arrived, go;
static void *worker(void *ptr){
  value=(int)(intptr_t)ptr;
  pthread_mutex_lock(&mutex);
  arrived++;
  pthread_cond_signal(&ready);
  while (!go)
    pthread_cond_wait(&start,&mutex);
  pthread_mutex_unlock(&mutex);
  for(int i=0;i<2000;i++){
    atomic_fetch_add(&total,1);
    pthread_mutex_lock(&mutex);
    protected++;
    pthread_mutex_unlock(&mutex);
  }
  return (void*)(intptr_t)(value*3);
}
int main(void){
  if(check_clone())return 4;
  pthread_t a,b;
  value=99;
  if(pthread_create(&a,0,worker,(void*)7)||pthread_create(&b,0,worker,(void*)8))return 2;
  pthread_mutex_lock(&mutex);
  while (arrived < 2)
    pthread_cond_wait(&ready,&mutex);
  go=1;
  pthread_cond_broadcast(&start);
  pthread_mutex_unlock(&mutex);
  void *ra,*rb;
  if(pthread_join(a,&ra)||pthread_join(b,&rb))return 3;
  printf("threads: total=%d mutex=%d tls=%d,%ld,%ld\n",total,protected,value,(long)ra,(long)rb);
  return total!=4000||protected!=4000||value!=99||ra!=(void*)21||rb!=(void*)24;
}
