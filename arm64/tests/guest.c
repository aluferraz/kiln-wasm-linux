// Freestanding AArch64 Linux program. Tests the normal Linux ABI, not the
// private Wasm backing-store call. One byte per page makes cache misses visible.
typedef unsigned long word;
static long call(long number, word a, word b, word c, word d, word e, word f) {
  register word nr asm("x8")=number;
  register word x0 asm("x0")=a;
  register word x1 asm("x1")=b;
  register word x2 asm("x2")=c;
  register word x3 asm("x3")=d;
  register word x4 asm("x4")=e;
  register word x5 asm("x5")=f;
  asm volatile("svc #0" : "+r"(x0) : "r"(nr),"r"(x1),"r"(x2),"r"(x3),"r"(x4),"r"(x5) : "memory");
  return (long)x0;
}
#define sc(n,a,b,c) call(n,(word)(a),(word)(b),(word)(c),0,0,0)
#define say(x) sc(64,1,x,sizeof(x)-1)
#define check(x) do {if(!(x)){say("Failed: " #x "\n");sc(93,1,0,0);}} while(0)
#include "syscalls.h"
void _start(void) {
  syscall_tests();
  enum {pages=1536,span=pages*4096};
  long address=call(222,0,span,3,34,-1,0);
  check(address>0);
  volatile unsigned char *bytes=(void*)address;
  for(int i=0;i<pages;i++)bytes[i*4096]=(i%251)+1;
  check(sc(226,address,span,1)==0);
  for(int i=0;i<pages;i++)check(bytes[i*4096]==(i%251)+1);
  check(sc(226,address,span,3)==0);
  long child=sc(220,17,0,0);
  check(child>=0);
  if(child==0){
    for(int i=0;i<pages;i++)bytes[i*4096]=0;
    for(int i=0;i<pages;i++)check(bytes[i*4096]==0);
    sc(93,42,0,0);
  }
  int status;
  check(sc(260,child,&status,0)==child);
  check(status==(42<<8));
  for(int i=0;i<pages;i++)check(bytes[i*4096]==(i%251)+1);
  check(sc(233,address,span,4)==0);
  for(int i=0;i<pages;i++)check(bytes[i*4096]==0);
  bytes[0]=42;
  check(bytes[0]==42);
  check(sc(215,address,span,0)==0);
  say("AArch64 demand paging, eviction and fork isolation passed\n");
  sc(93,0,0,0);
}
