// SPDX-License-Identifier: GPL-2.0-only
// Host-readable scheduler events for an explicitly profiled guest.
// Only task names, identifiers, durations and syscall numbers leave Linux.
#include <linux/atomic.h>
#include <linux/init.h>
#include <linux/sched.h>
#include <linux/slab.h>
#include <asm/wasm_imports.h>

#define CAPACITY 32768
struct record {
  u32 seq, kind, tid, tgid, cpu, arg;
  u64 ns;
  char comm[16];
  u64 duration;
};
static struct buffer {
  atomic_t count;
  u32 capacity;
  atomic_t calls[512];
  // Count and measure only operation classes, never memory addresses.
  atomic_t vm_count[16], vm_us[16], vm_short[16], vm_errors[16];
  struct record records[CAPACITY];
} *ring;
bool kiln_tracing;
static bool requested;
static int __init enable(char *s) {
  requested = true;
  return 1;
}
__setup("kiln.trace=1", enable);
static int __init start_profile(void) {
  if (!requested) return 0;
  BUILD_BUG_ON(sizeof(struct record) != 56);
  BUILD_BUG_ON(offsetof(struct buffer,records) != 2312);
  ring=kvzalloc(sizeof(*ring),GFP_KERNEL);
  if (!ring) return -ENOMEM;
  ring->capacity=CAPACITY | 0x10000;
  smp_store_release(&kiln_tracing,true);
  return 0;
}
early_initcall(start_profile);
__attribute__((export_name("kiln_profile"))) unsigned long kiln_profile(void) {
  return smp_load_acquire(&kiln_tracing) ? (unsigned long)ring : 0;
}
void kiln_event(u32 kind, struct task_struct *task, u32 arg, u64 duration) {
  struct buffer *b=ring;
  u32 seq=atomic_inc_return(&b->count);
  struct record *e=&b->records[(seq-1)&(CAPACITY-1)];
  WRITE_ONCE(e->seq,0);
  smp_wmb();
  e->kind=kind;
  e->tid=task->pid;
  e->tgid=task->tgid;
  e->cpu=raw_smp_processor_id();
  e->arg=arg;
  e->ns=wasm_kernel_get_now_nsec();
  memcpy(e->comm,task->comm,16);
  e->duration=duration;
  smp_store_release(&e->seq,seq);
}
void kiln_call_end(unsigned long nr,u64 start,unsigned long op,unsigned long len,long rc) {
  u64 end=wasm_kernel_get_now_nsec();
  u64 elapsed=end>=start?end-start:0;
  if(nr==254 && op<16) {
    atomic_inc(&ring->vm_count[op]);
    atomic_add((u32)(elapsed/1000),&ring->vm_us[op]);
    if((op==2 || op==3) && len<4096)atomic_inc(&ring->vm_short[op]);
    if(rc<0)atomic_inc(&ring->vm_errors[op]);
  }
  if (nr<512) atomic_inc(&ring->calls[nr]);
  if(elapsed>=1000000) kiln_event(3,current,nr,elapsed);
}
