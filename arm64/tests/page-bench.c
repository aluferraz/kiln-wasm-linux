// Compare repeated small accesses to the same backing on private and
// shared mappings. Keep the guest program and data identical across builds.
#include <stdint.h>
#include <stdio.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
static double now(void) {
  struct timespec t;
  if(clock_gettime(CLOCK_MONOTONIC,&t))_exit(10);
  return t.tv_sec*1e3+t.tv_nsec/1e6;
}
int main(void) {
  const size_t n=262144;
  for(int shared=0;shared<2;shared++){
    volatile uint32_t *p=mmap(NULL,n*sizeof(*p),PROT_READ|PROT_WRITE,
        (shared?MAP_SHARED:MAP_PRIVATE)|MAP_ANONYMOUS,-1,0);
    if(p==MAP_FAILED)return 1;
    for(size_t i=0;i<n;i+=1024)p[i]=42;
    for(int repetition=0;repetition<4;repetition++){
      uint64_t sum=0;
      double t=now();
      for(size_t i=0;i<n;i++)sum+=p[i];
      double elapsed=now()-t;
      if(sum!=n/1024*42)return 2;
      if(repetition)printf("%s %.3f\n",shared?"shared":"private",elapsed);
    }
    pid_t child=fork();
    if(child<0)return 3;
    if(!child){p[0]=8;_exit(0);}
    int status;
    if(waitpid(child,&status,0)!=child||status||p[0]!=(shared?8:42))return 4;
    if(munmap((void*)p,n*sizeof(*p)))return 5;
  }
  return 0;
}
