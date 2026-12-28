// All basic blocks are compiled within the current Wasm worker. The host
// cannot retain translations across exec or access a different process.
#include "pages.h"
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(offsetof(CPU,pc)==248 && offsetof(CPU,nzcv)==256 && offsetof(CPU,sp_el)==272,"register ABI");
__attribute__((import_module("kiln"),import_name("run")))
extern int compiled(CPU *,unsigned,const u32 *,unsigned,unsigned);

enum { BUCKETS=65536, WAYS=8, LIMIT=32, RESIDENT_PAGE=64 };
typedef struct { u64 pc; u32 epoch; unsigned len,id; } Block;
static _Thread_local Block *cache;
static _Thread_local unsigned serial,way;
static _Thread_local bool verbose;
static _Thread_local u64 retired;
static u32 epoch=1;
unsigned code_epoch(void){return epoch;}
void invalidate_code(void){epoch++;}
void jit_start(void){
  cache=calloc(BUCKETS,sizeof *cache);
  if(!cache)abort();
  verbose=getenv("KILN_JIT_STATS")!=NULL;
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
  b->id=++serial;
  // The execution lock keeps the page resident until compilation is
  // complete. Bit 6 allows the compiler to batch same-page successors.
  return compiled(c,b->id,(const u32 *)page,n|RESIDENT_PAGE,budget);
}
unsigned jit_execute(CPU *c,unsigned budget){
  if(c->pc%4){
    c->cur_insn_pc=c->pc;
    cpu_raise_sync(c,esr_make(EC_PC_ALIGN,0),c->pc);
    return 0;
  }
  // Associativity prevents two nearby shared libraries from continually
  // evicting one another at identical virtual page offsets.
  const u32 version=code_version(c->pc);
  const unsigned hash=((c->pc>>2)^(c->pc>>15)^(c->pc>>28))&(BUCKETS/WAYS-1);
  Block *set=&cache[hash*WAYS], *b=NULL;
  for(unsigned i=0;i<WAYS;i++){
    if(set[i].epoch==version && set[i].pc==c->pc){b=set+i;break;}
    if(!set[i].epoch && !b)b=set+i;
  }
  if(!b)b=set+(way++%WAYS);
  if(b->pc!=c->pc||b->epoch!=version)*b=(Block){.pc=c->pc,.epoch=version};
  if(b->len>budget)return 0;
  int n=b->len?compiled(c,b->id,NULL,0,budget):0;
  if(!n)n=translate(c,b,budget);
  if(n<0 || (unsigned)n>budget || (!n&&c->esr[1]==UINT64_MAX))abort();
  retired+=n;
  c->icount+=n;
  return n;
}
