// Sparse 48-bit user address space, one per interpreter process.
// Each 9-bit index selects a table or leaf. Page data is allocated on first use.
#include "pages.h"
#include "esr.h"
#include <errno.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  u8 *data;
  u64 va;
  u32 slot,version;
  u8 perm;
  bool recent, dirty, pin, shared, anonymous, file_private, unbound;
} Page;
typedef struct Table {
  unsigned used; // Nonempty child slots or mapped pages, including PROT_NONE.
  union {
    struct Table *child[512];
    Page leaf[512];
  };
} Table;

static Table root;
#ifdef __wasm__
extern void invalidate_code(void);
#else
static void invalidate_code(void){}
#endif
enum { VALID = 8, MAX_PAGES = 262144, MAX_VIRTUAL = 1048576, TABLE_BYTES = 64 * 1024 * 1024 };
static size_t mapped, tables = 1; // Include the static root.

#include "sv48.inc"
#include "cache.inc"

// The execution lock serializes updates. A block fits entirely in one
// guest page, so unrelated mmap/mprotect calls do not evict compiled code.
static u32 generation;
static void code_changed(Page *p){
  invalidate_code();
  if(++generation==0)abort();
  p->version=generation;
}

// The execution lock protects this direct-mapped cache of 2 MiB leaves.
// Retain only table addresses, never translated frames or permissions.
// prune() invalidates the slot before returning the table to the allocator.
enum { LEAVES = 256 };
typedef struct { u64 tag; Table *table; } LeafEntry;
static LeafEntry leaves[LEAVES];
static inline LeafEntry *entry_for(u64 va) {
  u64 tag = va >> 21;
  return &leaves[(tag ^ (tag >> 8) ^ (tag >> 16)) & (LEAVES - 1)];
}
static Table *find_leaf(u64 va, bool create) {
  if (va >= TOP)
    return NULL;
  LeafEntry *entry = entry_for(va);
  if (entry->table && entry->tag == va >> 21) return entry->table;
  Table *t = &root;
  for (int shift = 39; shift > 12; shift -= 9) {
    Table **slot = &t->child[(va >> shift) & 511];
    if (!*slot) {
      if (!create || tables >= TABLE_BYTES / sizeof(Table))
        return NULL;
      *slot = calloc(1, sizeof(Table));
      if (!*slot)
        return NULL;
      tables++;
      t->used++;
    }
    t = *slot;
  }
  *entry = (LeafEntry){va >> 21, t};
  return t;
}

static Page *find_page(u64 va) {
  Table *t = find_leaf(va, false);
  return t ? &t->leaf[(va >> 12) & 511] : NULL;
}

u32 code_version(u64 addr){
  Page *p=find_page(addr);
  return p && (p->perm&X)?p->version:0;
}

// Reclaim an empty leaf and any now-empty ancestors. Also handles incomplete
// paths left behind when allocating a new table fails.
static void prune(Table *t, u64 va, unsigned shift) {
  Table **slot = &t->child[(va >> shift) & 511];
  if (!*slot)
    return;
  if (shift > 21)
    prune(*slot, va, shift - 9);
  if (!(*slot)->used) {
    if (shift == 21) {
      LeafEntry *entry = entry_for(va);
      if (entry->table == *slot) entry->table = NULL;
    }
    free(*slot);
    *slot = NULL;
    t->used--;
    tables--;
  }
}

static bool range(u64 addr, u64 n) {
  return addr >= PAGE && addr < TOP && !(addr % PAGE) && n && n <= TOP - addr &&
         n <= MAX_VIRTUAL * PAGE;
}

// Inaccessible anonymous guard regions can exceed the whole backing
// arena. Keep these as sorted disjoint intervals. Committed subranges
// also have regular Sv48 leaves. Only munmap/MAP_FIXED removes coverage.
typedef struct { u64 lo, hi; } Reservation;
enum { MAX_RESERVATIONS = 2048 };
static Reservation reservations[MAX_RESERVATIONS];
static unsigned reservation_count;
static bool wide_range(u64 addr,u64 n){
  return addr >= PAGE && addr < TOP && !(addr % PAGE) && n && n <= TOP-addr &&
         n <= (2ULL << 40);
}
static unsigned first_after(u64 addr) {
  unsigned a=0,b=reservation_count;
  while(a<b){
    unsigned m=a+(b-a)/2;
    if(reservations[m].hi<=addr)a=m+1;
    else b=m;
  }
  return a;
}
static bool reserved(u64 va) {
  unsigned i=first_after(va);
  return i<reservation_count && reservations[i].lo<=va;
}
static u64 next_leaf(u64 cursor) {
  return (cursor | (512 * PAGE - 1)) + 1;
}
u64 find_gap(u64 start, u64 length) {
  if (!wide_range(start, length))return 0;
  u64 base=start;
  unsigned i=first_after(start);
  for(u64 cursor=start;cursor<base+length;){
    if(i<reservation_count && reservations[i].lo<base+length) {
      cursor=base=reservations[i++].hi;
    } else {
      Table *t=find_leaf(cursor,false);
      if(!t)cursor=next_leaf(cursor);
      else{
        bool occupied=t->leaf[(cursor>>12)&511].perm!=0;
        cursor+=PAGE;
        if(occupied)base=cursor;
      }
    }
    if(base>TOP-length)return 0;
  }
  return base;
}
bool reserve_pages(u64 base,u64 n) {
  if(find_gap(base,n)!=base || !base)return false;
  unsigned i=first_after(base);
  u64 end=base+UP(n);
  bool left=i && reservations[i-1].hi==base;
  bool right=i<reservation_count && reservations[i].lo==end;
  if(left && right){
    reservations[i-1].hi=reservations[i].hi;
    memmove(reservations+i,reservations+i+1,(reservation_count-i-1)*sizeof(Reservation));
    reservation_count--;
  }else if(left)reservations[i-1].hi=end;
  else if(right)reservations[i].lo=base;
  else{
    if(reservation_count==MAX_RESERVATIONS)return false;
    memmove(reservations+i+1,reservations+i,(reservation_count-i)*sizeof(Reservation));
    reservations[i]=(Reservation){base,end};
    reservation_count++;
  }
  return true;
}
static bool release_reservation(u64 base,u64 end) {
  unsigned i=first_after(base);
  while(i<reservation_count && reservations[i].lo<end){
    Reservation old=reservations[i];
    if(old.lo<base && old.hi>end){
      if(reservation_count==MAX_RESERVATIONS)return false;
      memmove(reservations+i+2,reservations+i+1,(reservation_count-i-1)*sizeof(Reservation));
      reservations[i].hi=base;
      reservations[i+1]=(Reservation){end,old.hi};
      reservation_count++;
      break;
    }
    if(old.lo<base)reservations[i++].hi=base;
    else if(old.hi>end){reservations[i].lo=end;break;}
    else{
      memmove(reservations+i,reservations+i+1,(reservation_count-i-1)*sizeof(Reservation));
      reservation_count--;
    }
  }
  return true;
}

bool map_pages(u64 base, u64 n, unsigned prot) {
  if (!range(base, n))
    return false;
  size_t pages = 0;
  for (u64 a = base; a < base + n; a += PAGE) {
    Table *t = find_leaf(a, true);
    if (t && !t->leaf[(a >> 12) & 511].perm)
      pages++;
    if (!t || mapped + pages > MAX_VIRTUAL) {
      // No permissions have changed yet. Visit each 2 MiB leaf once.
      const u64 span = 512 * PAGE;
      for (u64 b = base & ~(span - 1); b <= a; b += span)
        prune(&root, b, 39);
      return false;
    }
  }
  for (u64 a = base; a < base + n; a += PAGE) {
    Table *t = find_leaf(a, false);
    Page *p = &t->leaf[(a >> 12) & 511];
    if ((p->perm|prot)&X)code_changed(p);
    if (!p->perm)
      t->used++;
    p->va=a;
    p->anonymous = (prot & ANON_PAGE) != 0;
    if (!writeback(p)||!update_access(p,prot))return false;
    p->perm = VALID | (prot & 7);
  }
  mapped += pages;
  return true;
}

bool protect_pages(u64 base, u64 n, unsigned prot) {
  if (!range(base, n))
    return false;
  for (u64 a = base; a < base + n; a += PAGE) {
    Page *p = find_page(a);
    if ((!p || !p->perm) ? !reserved(a) : (p->shared && (prot & X)))
      return false;
  }
  for (u64 a=base;a<base+n;a+=PAGE){
    Page *p=find_page(a);
    if(!p || !p->perm){
      if(!prot)continue;
      if(!map_pages(a,PAGE,ANON_PAGE))return false;
      p=find_page(a);
    }
    if ((p->perm^prot)&X)code_changed(p);
    if(!writeback(p)||!update_access(p,prot))return false;
  }
  for (u64 a = base; a < base + n; a += PAGE){
    Page *p=find_page(a);
    if(p && p->perm)p->perm=VALID | (prot&7);
  }
  return true;
}

// Called under the same execution lock as mmap, mprotect and munmap.
// Only anonymous private mappings can be reconstructed from empty slots.
// Check every page first to avoid partial discard across a file mapping.
int advise_pages(u64 base, u64 len, int advice) {
  if (base % PAGE)
    return -EINVAL;
  if (!len)
    return 0;
  if (!range(base, len))
    return -ENOMEM;
  // NORMAL, RANDOM, SEQUENTIAL and WILLNEED are advisory access hints.
  bool discard = advice == 4 || advice == 8; // DONTNEED, FREE
  if (!discard && (advice < 0 || advice > 3))
    return -EINVAL;
  for (u64 va = base; va < base + len; va += PAGE) {
    Page *p = find_page(va);
    if (!p || !p->perm){
      if(reserved(va))continue;
      return -ENOMEM;
    }
    if (discard && (!p->anonymous || p->shared || p->file_private))
      return -EOPNOTSUPP;
  }
  if (!discard)
    return 0;
  for (u64 va = base; va < base + len; va += PAGE) {
    Page *p = find_page(va);
    if (p && (p->slot || p->data)) {
      if (p->perm & X)
        invalidate_code();
      forget(p);
      *p = (Page){.perm = p->perm, .va = va, .anonymous = true};
      if(p->perm&X)code_changed(p);
    }
  }
  return 0;
}

int unmap_pages(u64 base, u64 n) {
  if (!wide_range(base, n))return -EINVAL;
  if (!release_reservation(base,base+UP(n)))return -ENOMEM;
#ifdef __wasm__
  unsigned reset = 0;
#endif
  for (u64 a = base; a < base + n; a += PAGE) {
    Table *t = find_leaf(a, false);
    if (!t){a=next_leaf(a)-PAGE;continue;}
    Page *p = &t->leaf[(a >> 12) & 511];
    if (p->perm) {
#ifdef __wasm__
      // Replace each contiguous private backing range once. A partial
      // munmap or MAP_FIXED replacement must leave both neighbors intact.
      if (p->file_private) {
        if (!reset) {
          reset = 1;
          for (u64 b = a + PAGE; b < base + n; b += PAGE) {
            Page *next = find_page(b);
            if (!next || !next->file_private || next->slot != p->slot + reset)
              break;
            reset++;
          }
          if (syscall(254,7,p->slot-1,reset,0,0,0) < 0) return -errno;
        }
        reset--;
      }
#endif
      if(p->perm&X)code_changed(p);
      forget(p);
      *p = (Page){0};
      mapped--;
      if (!--t->used)
        prune(&root, a, 39);
    }
  }
  return 0;
}

// NULL cpu is a non-faulting probe or a syscall copy. Report the first
// inaccessible byte and distinguish a missing mapping from a permission fault.
static u8 *lookup(CPU *cpu, u64 a, unsigned perm) {
  Page *p = find_page(a);
  unsigned status;
  if (!p || !p->perm)
    status = reserved(a) ? FSC_PERM_L3 : FSC_TRANS_L3;
  else if (!(p->perm & perm))
    status = FSC_PERM_L3;
  else {
    if (p->data || fault(p)) {
      p->recent = true;
      if (perm == W) {
        p->dirty = true;
        if(p->perm&X)code_changed(p);
      }
      return p->data + (a % PAGE);
    }
    status = FSC_EXTERNAL;
  }
  if (cpu)
    cpu_raise_sync(
        cpu, esr_make(perm == X ? EC_IABORT_LOWER : EC_DABORT_LOWER, iss_dabort(perm == W, status)),
        a);
  return NULL;
}

static bool transfer(CPU *cpu, u64 a, void *buf, size_t len, unsigned perm) {
  if (!len)
    return true;
  u8 *ptr = lookup(cpu, a, perm);
  if (!ptr)
    return false;
  size_t n = PAGE - (a % PAGE);
  // Pin cross-page ranges during the preflight, including the first
  // frame, so cache replacement cannot invalidate a staged transfer.
  if (len > n) {
    const u64 first = DOWN(a);
    u64 b = first;
    while (b < a + len) {
      if (!lookup(cpu, b == first ? a : b, perm)) {
        for (u64 old = first; old < b; old += PAGE)
          find_page(old)->pin = false;
        return false;
      }
      find_page(b)->pin = true;
      b += PAGE;
    }
    for (u64 old = first; old < b; old += PAGE)
      find_page(old)->pin = false;
  }
  for (;;) {
    if (n > len)
      n = len;
    Page *current=find_page(a);
    if (perm == W) {
      memcpy(ptr,buf,n);
      if(current->shared&&!refresh_shared(current,a,n,true))return false;
    }else{
      if(current->shared&&!refresh_shared(current,a,n,false))return false;
      memcpy(buf,ptr,n);
    }
    len -= n;
    if (!len)
      return true;
    a += n;
    buf = (u8 *)buf + n;
    ptr = find_page(a)->data;
    n = PAGE;
  }
}

#ifdef __wasm__
extern void execution_lock(void),execution_unlock(void);
#else
static void execution_lock(void){}
static void execution_unlock(void){}
#endif
bool copyin(void *dst,u64 src,size_t n) {
  execution_lock();
  bool ok=transfer(NULL,src,dst,n,R);
  execution_unlock();
  return ok;
}
bool copyout(u64 dst, const void *src, size_t n) { execution_lock(); bool ok=transfer(NULL,dst,(void *)src,n,W);execution_unlock();return ok; }
char *readpath(char *dst, u64 src) {
  for (int i = 0; i < 4096; i++) {
    if (!copyin(dst + i, src + i, 1))
      return NULL;
    if (!dst[i])
      return dst;
  }
  return NULL;
}

// Scalar loads and stores dominate translated GUI code. Keep the common
// case to one lookup and one fixed-width unaligned Wasm operation. The
// general path handles faults, shared pages and executable invalidation.
static inline __attribute__((always_inline)) u8 *resident_scalar(u64 address,unsigned n,unsigned access) {
  if (!n || n>16 || n>PAGE-address%PAGE) return NULL;
  Page *p=find_page(address);
  if (!p || !p->data || p->shared || !(p->perm&access)) return NULL;
  if (access==W) {
    if (p->perm&X) return NULL;
    p->dirty=true;
  }
  p->recent=true;
  return p->data+address%PAGE;
}

#ifdef __wasm__
// Width and direction are fixed at translation, never decoded in the
// resident path. Preserve the complete intrinsic for all slow paths.
typedef int (*Intrinsic)(CPU *,u32);
extern int emit_ldst_register(CPU *,u32), emit_ldst_pair(CPU *,u32);
#define SCALAR(NAME,TYPE,LOAD) \
static int NAME(CPU *c,u32 insn) { \
    u64 address=reg_xsp(c,(insn>>5)&31)+(((insn>>10)&4095)*sizeof(TYPE)); \
    u8 *p=resident_scalar(address,sizeof(TYPE),LOAD?R:W); \
    if (!p) return emit_ldst_register(c,insn); \
    unsigned rt=insn&31; \
    TYPE value; \
    if (LOAD) { memcpy(&value,p,sizeof value); set_x(c,rt,value); } \
    else { value=reg_x(c,rt); memcpy(p,&value,sizeof value); } \
    c->cur_insn_pc=c->pc; c->pc+=4; \
    return 0; \
}
SCALAR(ld8,u8,1)
SCALAR(ld16,uint16_t,1)
SCALAR(ld32,u32,1)
SCALAR(ld64,u64,1)
SCALAR(st8,u8,0)
SCALAR(st16,uint16_t,0)
SCALAR(st32,u32,0)
SCALAR(st64,u64,0)
#undef SCALAR

static inline __attribute__((always_inline)) int pair64(CPU *c,u32 insn,bool load){
    const unsigned rt=insn&31,rn=(insn>>5)&31,rt2=(insn>>10)&31,mode=(insn>>23)&3;
    const u64 base=reg_xsp(c,rn);
    // Signed scaled imm7, with post-index using the original base.
    const u64 updated=base+(u64)((int32_t)(insn<<10)>>25)*8;
    u8 *p=resident_scalar(mode==1?base:updated,16,load?R:W);
    if (!p) return emit_ldst_pair(c,insn);
    u64 a,b;
    if(load){
        memcpy(&a,p,8); memcpy(&b,p+8,8);
        set_x(c,rt,a); set_x(c,rt2,b);
    }else{
        a=reg_x(c,rt); b=reg_x(c,rt2);
        memcpy(p,&a,8); memcpy(p+8,&b,8);
    }
    if(mode&1)set_xsp(c,rn,updated);
    c->cur_insn_pc=c->pc; c->pc+=4;
    return 0;
}
static int ldp64(CPU *c,u32 insn){return pair64(c,insn,true);}
static int stp64(CPU *c,u32 insn){return pair64(c,insn,false);}
Intrinsic lower_data(u32 insn){
    static Intrinsic const scalar[2][4]={{st8,st16,st32,st64},{ld8,ld16,ld32,ld64}};
    // Only unsigned immediate scalar LDR/STR and integer 64-bit pairs.
    // Signed, SIMD, exclusive, and atomic forms keep their own handlers.
    if((insn&0x3f800000)==0x39000000)return scalar[(insn>>22)&1][insn>>30];
    if((insn&0xfe000000)==0xa8000000)return insn&(1<<22)?ldp64:stp64;
    return NULL;
}
#endif

bool mem_read(CPU *c, u64 a, unsigned n, u64 *v) {
  *v=0;
  const u8 *p=n<=8?resident_scalar(a,n,R):NULL;
  if(p){
    switch(n){
      case 1: *v=*p; return true;
      case 2: memcpy(v,p,2); return true;
      case 4: memcpy(v,p,4); return true;
      case 8: memcpy(v,p,8); return true;
    }
  }
  return n<=8 && transfer(c,a,v,n,R);
}
bool mem_write(CPU *c,u64 a,unsigned n,u64 v) {
  u8 *p=n<=8?resident_scalar(a,n,W):NULL;
  if(p){
    switch(n){
      case 1: *p=(u8)v; return true;
      case 2: memcpy(p,&v,2); return true;
      case 4: memcpy(p,&v,4); return true;
      case 8: memcpy(p,&v,8); return true;
    }
  }
  return n<=8 && transfer(c,a,&v,n,W);
}
bool mem_read128(CPU *c, u64 a, V128 *v) { return transfer(c, a, v, 16, R); }
bool mem_write128(CPU *c, u64 a, const V128 *v) { return transfer(c, a, (void *)v, 16, W); }
bool mem_ifetch(CPU *c, u64 a, u32 *v) {
  if (a % 4) {
    cpu_raise_sync(c, esr_make(EC_PC_ALIGN, 0), a);
    return false;
  }
  return transfer(c, a, v, 4, X);
}
#ifdef __wasm__
// Exclusive operations are compiled to direct Wasm memory primitives.
// Shared mappings additionally require an atomic kernel commit, because
// other processes have separate Wasm memories and may race with this one.
static _Thread_local struct {
  CPU before;
  Page *page;
  u32 offset, size;
  u8 pair[32];
} direct;

void commit_direct(CPU *c) {
  if(!direct.page)return;
  Page *p=direct.page;
  direct.page=NULL;
  p->pin=false;
  if(c->esr[1]!=UINT64_MAX)return;
  memcpy(direct.pair+direct.size,p->data+direct.offset,direct.size);
  if(sv48(8,p,(uintptr_t)direct.pair,direct.offset,direct.size)){
    int err=errno;
    *c=direct.before;
    c->pc=c->cur_insn_pc;
    if(err!=EAGAIN)cpu_raise_sync(c,esr_make(EC_DABORT_LOWER,FSC_EXTERNAL),p->va+direct.offset);
  }
}
#endif

void *mem_host_ptr(CPU *c,u64 a,unsigned n,AccType type){
  if(!n||n>PAGE-a%PAGE)return NULL;
  void *ptr=lookup(NULL,a,type==ACC_WRITE?W:type==ACC_READ?R:X);
#ifdef __wasm__
  Page *page=find_page(a);
  if(ptr&&c&&page->shared){
    if(n>16||!refresh_shared(page,a,n,false))return NULL;
    if(type==ACC_WRITE){
      if(direct.page)return NULL;
      direct.before=*c;
      direct.page=page;
      direct.offset=a%PAGE;
      direct.size=n;
      page->pin=true;
      memcpy(direct.pair,ptr,n);
    }
  }
#endif
  return ptr;
}

#ifdef __wasm__
// Allocate from the far end of the arena to avoid interleaving file
// mappings and the anonymous allocator. Reuse holes after a fixed remap.
// The execution lock is held across reservation, rebind and publication.
bool private_file_pages(u64 address,u64 length,unsigned prot,int fd,u64 offset){
  if(!private_files || !range(address,length) || fd<0 || offset>UINT32_MAX ||
     length>UINT32_MAX-offset || length>MAX_PAGES*PAGE) return false;
  unsigned count=UP(length)/PAGE,run=0,start=MAX_PAGES;
  while(start && run!=count){
    start--;
    if(allocated[start/32]&(1u<<(start%32)))run=0;
    else run++;
  }
  if(run!=count)return false;
  if(syscall(254,9,start,count,fd,(u32)(offset/PAGE),0)<0){
    // Unsupported backing types are rejected before the fixed remap.
    if(errno==EOPNOTSUPP)return false;
    goto restore;
  }
  if(!map_pages(address,length,prot))goto restore;
  for(unsigned i=0;i<count;i++){
    unsigned slot=start+i;
    Page *p=find_page(address+i*PAGE);
    allocated[slot/32]|=1u<<(slot%32);
    p->slot=slot+1;
    p->file_private=p->unbound=true;
  }
  return true;
restore:
  // A failed MAP_FIXED can have removed the old reservation. Never
  // reissue the slots if restoring anonymous backing fails.
  if(syscall(254,7,start,count,0,0,0)<0)
    for(unsigned slot=start;slot<start+count;slot++)
      allocated[slot/32]|=1u<<(slot%32);
  return false;
}

int shared_pages(u64 address,u64 length,unsigned prot,int fd,u64 offset){
  // Reserve a contiguous run for a Linux file mapping. The VMA is inherited
  // by clone; uncached transfers use the shared Linux page cache.
  if(prot&X)return -ENOTSUP;
  if(!range(address,length)||offset>UINT32_MAX)return -EINVAL;
  unsigned count=UP(length)/PAGE,run=0,start=0;
  for(unsigned i=0;i<MAX_PAGES;i++){
    if(allocated[i/32]&(1u<<(i%32))){run=0;continue;}
    if(++run==count){start=i+1-count;break;}
  }
  if(run!=count)return -ENOMEM;
  if(syscall(254,6,start,count,fd,(u32)(offset/PAGE),prot&3)<0)return -errno;
  if(!map_pages(address,length,prot)){
    syscall(254,7,start,count,0,0,0);
    return -ENOMEM;
  }
  for(unsigned j=0;j<count;j++){
    unsigned slot=start+j;
    Page *p=find_page(address+j*PAGE);
    p->slot=slot+1;
    p->shared=true;
    allocated[slot/32]|=1u<<(slot%32);
    if(!bind_slot(p)){
      unmap_pages(address,length);
      syscall(254,7,start,count,0,0,0);
      return -ENOMEM;
    }
  }
  return 0;
}
#endif

#ifdef __wasm__
#include "checkpoint.inc"
#endif
