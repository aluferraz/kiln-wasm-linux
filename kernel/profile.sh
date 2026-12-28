#!/bin/sh
set -eu
cp /profile.c arch/wasm/kernel/kiln-profile.c
echo 'obj-y += kiln-profile.o' >>arch/wasm/kernel/Makefile
cat >include/linux/kiln-profile.h <<'HEADER'
#include <linux/types.h>
struct task_struct;
extern bool kiln_tracing;
void kiln_event(u32, struct task_struct *, u32, u64);
void kiln_call_end(unsigned long,u64,unsigned long,unsigned long,long);
HEADER
sed -i '1i#include <linux/kiln-profile.h>
/trace_sched_switch(preempt, prev, next, prev_state);/a\        if (unlikely(READ_ONCE(kiln_tracing))) kiln_event(1,prev,next->pid,prev_state);
/trace_sched_wakeup(p);/a\    if (unlikely(READ_ONCE(kiln_tracing))) kiln_event(2,p,current->pid,0);
/trace_sched_wakeup_new(p);/a\    if (unlikely(READ_ONCE(kiln_tracing))) kiln_event(2,p,current->pid,0);
' kernel/sched/core.c
sed -i '1i#include <linux/kiln-profile.h>
/struct pt_regs \*regs = current_pt_regs();/a\    u64 kiln_start = 0;
/if (nr < 0 || nr >= ARRAY_SIZE(syscall_table))/i\        if (unlikely(READ_ONCE(kiln_tracing))) kiln_start=wasm_kernel_get_now_nsec();
/regs->syscall_return = syscall_table\[nr\](regs);/a\        if (unlikely(kiln_start)) kiln_call_end(nr,kiln_start,arg0,arg5,regs->syscall_return);
' arch/wasm/kernel/syscall.c
