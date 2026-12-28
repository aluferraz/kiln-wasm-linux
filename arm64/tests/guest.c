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
// Exercise an unchanged branch whose destination is rewritten between
// calls, then unmap and recreate both pages at the original address.
static void relink_test(void) {
  long base=call(222,0,8192,3,34,-1,0);
  check(base>0);
  for(unsigned generation=1;generation<=2;++generation){
    volatile unsigned *code=(void*)base;
    code[0]=0x14000400;  // B +4096
    check(sc(226,base,4096,5)==0);
    for(unsigned value=1;value<=8;++value){
      check(sc(226,base+4096,4096,3)==0);
      unsigned expected=value+generation*100;
      code[1024]=0x52800000|(expected<<5); // MOVZ W0, #expected
      code[1025]=0xd65f03c0; // RET
      check(sc(226,base+4096,4096,5)==0);
      unsigned (*fn)(void)=(void*)base;
      for(unsigned j=0;j<64;++j)check(fn()==expected);
    }
    check(sc(215,base,8192,0)==0);
    if(generation==1)check(call(222,base,8192,3,34|16,-1,0)==base);
  }
  say("Changed branch destination and executable remap passed\n");
}

// Use real AArch64 instructions so the same compiled function encounters
// warm pages, protection changes, faults, and executable code writes.
static void resident_test(void) {
  long base=call(222,0,8192,3,34,-1,0);
  check(base>0);
  word cursor=base+33, a=0x123456789abcdef0ul, b=~a;
  *(volatile word*)base=0;  // make the page resident
  asm volatile("stp %1,%2,[%0,#-16]!" : "+&r"(cursor) : "r"(a),"r"(b) : "memory");
  check(cursor==base+17);
  word first,second;
  asm volatile("ldp %1,%2,[%0],#16" : "+&r"(cursor),"=&r"(first),"=&r"(second) :: "memory");
  check(first==a && second==b && cursor==base+33);
  word alias=base+9;
  asm volatile("ldr %0,[%0,#8]" : "+r"(alias) :: "memory");
  check(alias==a);

  word act[4]={(word)handler,4,0,0};
  check(call(134,11,(word)act,0,8,0,0)==0);
  check(sc(226,base+4096,4096,0)==0);
  cursor=base+4088;
  caught=0;
  asm volatile("ldp %1,%2,[%0],#16" : "+&r"(cursor),"+&r"(first),"+&r"(second) :: "memory");
  check(caught==11 && cursor==base+4088 && first==a && second==b);
  check(sc(226,base,4096,1)==0);
  cursor=base+33;
  caught=0;
  asm volatile("stp xzr,xzr,[%0,#-16]!" : "+r"(cursor) :: "memory");
  check(caught==11 && cursor==base+33);
  caught=0;
  asm volatile("str xzr,[%0]" :: "r"(base+17) : "memory");
  check(caught==11);
  alias=base+17;
  asm volatile("ldr %0,[%0]" : "+r"(alias) :: "memory");
  check(alias==a);
  act[0]=0;
  check(call(134,11,(word)act,0,8,0,0)==0);

  check(sc(226,base,4096,7)==0);
  unsigned (*fn)(void)=(void*)base;
  for(unsigned i=1;i<=8;i++){
    word code=0xd65f03c052800000ul|((word)i<<5); // MOVZ W0,i then RET
    asm volatile("str %0,[%1]" :: "r"(code),"r"(base) : "memory");
    check(fn()==i);
  }
  check(sc(215,base,8192,0)==0);
  say("Resident data access, writeback, faults and code invalidation passed\n");
}

void _start(void) {
  resident_test();
  relink_test();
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
