#include <pthread.h>
#include <stdio.h>
#include <stdatomic.h>
#include <stdint.h>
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
