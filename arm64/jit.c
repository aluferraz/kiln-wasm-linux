// The host may cache relocatable code across identical runtime images.
// Dispatch slots, memory bindings and operands belong to this instance.
#include "pages.h"
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(offsetof(CPU,pc)==248 && offsetof(CPU,nzcv)==256 && offsetof(CPU,sp_el)==272,"register ABI");
__attribute__((import_module("kiln"),import_name("run")))
extern int compiled(CPU *,unsigned,const u32 *,unsigned,unsigned);

enum { THREAD_SLOTS=2048, DEFAULT_SLOTS=16384, DESKTOP_SLOTS=65536, WAYS=8, LIMIT=32,
       SHAPE_WORDS=8, SHAPE_ROWS=768, DESKTOP_ROWS=1536,
       RESIDENT_PAGE=64, BIND_SLOT=128, LARGE_CACHE=256 };
typedef int (*Entry)(CPU *, unsigned);
typedef struct Block {
  u64 pc;
  u32 version,checked;
  unsigned char len,reused;
  unsigned short row;
  Entry run;
  struct Block *next, *alternate;
} Block;

// JS replaces evicted functions with a type-compatible cache miss.
__attribute__((export_name("kiln_miss")))
int jit_miss(CPU *cpu, unsigned budget){return 0;}

static _Thread_local Block *cache;
static _Thread_local unsigned slots;
static bool primary_started;
static _Thread_local unsigned serial,way;
static _Thread_local bool verbose;
static _Thread_local u64 retired;
static u32 epoch=1;
unsigned code_epoch(void){return epoch;}
void invalidate_code(void){if(!++epoch)abort();}
// These queries run only on the cold compiler path, in the calling
// thread's instance. No shared addresses cross process boundaries.
__attribute__((export_name("kiln_slots")))
unsigned jit_slots(void){return slots;}
__attribute__((export_name("kiln_reused")))
unsigned jit_reused(unsigned index){return index<slots && cache[index].reused;}

// Shape functions are straight-line code with one pass over a bounded
// block. The dispatch budget check precedes every call. These functions
// receive the immutable operands in place of the loop budget, which only
// optimized functions need. Row zero restores the normal two-argument ABI.
static inline u32 *row_address(unsigned row){
  return (u32 *)(cache+slots)+(row-1)*SHAPE_WORDS;
}
static inline unsigned row_count(void){
  return slots==DESKTOP_SLOTS?DESKTOP_ROWS:SHAPE_ROWS;
}
__attribute__((export_name("kiln_shape")))
unsigned jit_shape(unsigned index,unsigned row){
  if(index>=slots||row>row_count())return 0;
  cache[index].row=row;
  return row?(uintptr_t)row_address(row):0;
}
static inline int run_block(CPU *c,Block *b,unsigned budget){
  return b->run(c,b->row?(uintptr_t)row_address(b->row):budget);
}

void jit_start(void){
  // Only the main thread of an opted-in desktop process gets a large
  // cache. Helper threads share the address space, not the Wasm table.
  slots=THREAD_SLOTS;
  if(!primary_started){
    primary_started=true;
    slots=DEFAULT_SLOTS;
    const char *mode=getenv("KILN_JIT_CACHE");
    if(mode&&!strcmp(mode,"desktop"))slots=DESKTOP_SLOTS;
  }
  cache=calloc(1,slots*sizeof *cache+row_count()*SHAPE_WORDS*sizeof(u32));
  if(!cache)abort();
  verbose=getenv("KILN_JIT_STATS")!=NULL;
}
void jit_after_fork(void){
  // The child inherits the linear memory but owns a fresh function table.
  memset(cache,0,slots*sizeof *cache);
  serial=way=0;
  retired=0;
}
void jit_report(void){
  free(cache);
  cache=NULL;
  if(verbose)fprintf(stderr,"kiln jit blocks=%u retired=%llu\n",serial,retired);
}

static int translate(CPU *c,Block *b,unsigned budget){
  unsigned n=0;
  // Stay within one executable page. Translation never probes beyond the
  // mapped page and never makes a speculative guest access fault visible.
  u8 *page=mem_host_ptr(c,c->pc,4,ACC_EXEC);
  if(!page){
    u32 unused;
    c->cur_insn_pc=c->pc;
    mem_ifetch(c,c->pc,&unused);
    return 0;
  }
  while(n<LIMIT && n<budget && c->pc%PAGE+(n+1)*4<=PAGE){
    u32 word;
    memcpy(&word,page+4*n,4);
    // System-register reads observe the retired count at block entry.
    if(n && (word&0xfff00000u)==0xd5300000u)break;
    n++;
    if((word&0x1c000000)==0x14000000)break;
  }
  if(!n)return 0;
  b->len=(n==budget && n<LIMIT)?0:n;
  b->reused=0;
  b->row=0;
  serial++;
  // The execution lock keeps the page resident until compilation is
  // complete. Bit 6 allows the compiler to batch same-page successors.
  // Only the translator installs a slot. Hits call the Wasm function
  // directly, after checking PC, executable page version and slice budget.
  unsigned mode=RESIDENT_PAGE|BIND_SLOT;
  if(slots==DESKTOP_SLOTS)mode|=LARGE_CACHE;
  unsigned index=compiled(c,b-cache,(const u32 *)page,n|mode,budget);
  if(!index)abort();
  b->run=(Entry)(uintptr_t)index;
  return run_block(c,b,budget);
}
// A link is a prediction into the fixed-size cache, never a permission
// grant. Reused slots must match the PC. Any executable mapping change
// requires revalidating the page generation before taking a link again.
static Block *resolve(u64 pc){
  const u32 version=code_version(pc);
  const unsigned hash=((pc>>2)^(pc>>15)^(pc>>28))&(slots/WAYS-1);
  Block *set=&cache[hash*WAYS], *b=NULL;
  for(unsigned i=0;i<WAYS;i++){
    if(set[i].version==version && set[i].pc==pc){b=set+i;break;}
    if(!set[i].version && !b)b=set+i;
  }
  if(!b)b=set+(way++%WAYS);
  if(b->pc!=pc||b->version!=version)*b=(Block){.pc=pc,.version=version};
  b->checked=epoch;
  return b;
}

unsigned jit_execute(CPU *c,unsigned budget){
  Block *previous=NULL;
  unsigned remaining=budget;
  while(remaining){
    u64 pc=c->pc;
    Block *b=previous?previous->next:NULL;
    if(!b || b->pc!=pc || b->checked!=epoch){
      b=previous?previous->alternate:NULL;
      if(!b || b->pc!=pc || b->checked!=epoch){
        if(pc%4){
          c->cur_insn_pc=pc;
          cpu_raise_sync(c,esr_make(EC_PC_ALIGN,0),pc);
          break;
        }
        b=resolve(pc);
        if(previous){
          previous->alternate=previous->next;
          previous->next=b;
        }
      }
    }
    if(b->len>remaining)break;
    int n=b->len?run_block(c,b,remaining):0;
    if(!n)n=translate(c,b,remaining);
    else if(b->reused<255)b->reused++;
    if(n<0 || (unsigned)n>remaining || (!n&&c->esr[1]==UINT64_MAX))abort();
    c->icount+=n;
    remaining-=n;
    if(c->esr[1]!=UINT64_MAX || c->stop || c->halted)break;
    previous=b;
  }
  retired+=budget-remaining;
  return budget-remaining;
}
