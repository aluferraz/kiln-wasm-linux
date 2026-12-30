// Page-number fields are indices into the per-process Linux backing arena.
// Sv48 tables themselves are reserved and walked by arch/wasm syscall 254.
#ifdef __wasm__
#include <unistd.h>
#include <sys/syscall.h>
static int sv48(unsigned op, Page *p, uintptr_t value, unsigned offset, unsigned length){
  return syscall(254,op,(u32)p->va,(u32)(p->va>>32),value,offset,length);
}
static bool bind_slot(Page *p){
  return !sv48(1,p,p->slot-1,p->perm&7,0);
}
static bool update_access(Page *p,unsigned prot){
  return !p->slot || p->unbound || !sv48(5,p,p->slot-1,prot&7,0);
}
static bool refresh_shared(Page *p,u64 addr,size_t n,bool store){
  if(!p->shared)return true;
  unsigned offset=addr%PAGE;
  if(n>PAGE-offset)n=PAGE-offset;
  return !sv48(store?3:2,p,(uintptr_t)(p->data+offset),offset,n);
}
#else
static bool update_access(Page *p,unsigned prot){return true;}
static bool refresh_shared(Page *p,u64 addr,size_t n,bool store){return true;}
#endif
