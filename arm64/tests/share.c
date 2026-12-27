// Exercise shared mappings using Linux AArch64 userspace syscalls.
#include <fcntl.h>
#include <stdio.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
#include <stdlib.h>
#define CHECK(expr) do { if(!(expr)){perror(#expr);return 1;} }while(0)
int main(void){
  char path[]="/tmp/test-share-XXXXXX";
  int fd=mkstemp(path);
  CHECK(fd>=0);
  unlink(path);
  CHECK(!ftruncate(fd,8192));
  volatile int *shared=mmap(NULL,8192,PROT_READ|PROT_WRITE,MAP_SHARED,fd,0);
  volatile int *anon=mmap(NULL,4096,PROT_READ|PROT_WRITE,MAP_SHARED|MAP_ANONYMOUS,-1,0);
  CHECK(shared!=MAP_FAILED && anon!=MAP_FAILED);
  shared[0]=13;
  __atomic_store_n(anon,4,__ATOMIC_RELEASE);
  CHECK(anon[0]==4);
  __atomic_store_n(anon+1,0,__ATOMIC_RELEASE);
  int pid=fork();
  CHECK(pid>=0);
  if(!pid){
    if(shared[0]!=13||anon[0]!=4)_exit(22);
    shared[1025]=55;
    __atomic_store_n(anon,42,__ATOMIC_RELEASE);
    for(int i=0;i<100;i++)__atomic_fetch_add(anon+1,1,__ATOMIC_SEQ_CST);
    _exit(0);
  }
  for(int i=0;i<100;i++)__atomic_fetch_add(anon+1,1,__ATOMIC_SEQ_CST);
  int status;
  CHECK(waitpid(pid,&status,0)==pid && status==0);
  CHECK(shared[1025]==55 && __atomic_load_n(anon,__ATOMIC_ACQUIRE)==42);
  CHECK(anon[1]==200);
  int value;
  CHECK(pread(fd,&value,sizeof value,4100)==4 && value==55);
  CHECK(!munmap((void*)shared,8192));
  CHECK(!munmap((void*)anon,4096));
  puts("shared anonymous and file mappings passed");
}
