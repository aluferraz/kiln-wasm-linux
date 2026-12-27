#include "arm64.h"

void fpsr_sync(CPU *c);

void arm64_reset(CPU *c, u64 entry, u64 sp) {
    cpu_reset(c, entry, 0);
    c->sp_sel = 0;
    c->daif = 0;
    c->sp_el[0] = sp;
}

void exception_take(CPU *c, ExcKind kind, u64 esr, u64 far, u64 ret_addr) {
    (void)kind;
    c->esr[1] = esr;
    c->far[1] = far;
    c->pc = ret_addr;
    c->excl_valid = false;
}

void cpu_raise_sync(CPU *c, u64 esr, u64 far) {
    exception_take(c, EXC_SYNC, esr, far, c->cur_insn_pc);
}

extern unsigned jit_execute(CPU *,unsigned);
int arm64_run(CPU *c,u32 budget){
    c->esr[1]=UINT64_MAX;
    while(budget && !c->stop) {
        const unsigned n=jit_execute(c,budget);
        c->halted=false;
        if(c->esr[1]!=UINT64_MAX || n==0)break;
        budget-=n;
    }
    fpsr_sync(c);
    if(c->stop)return ARM64_HALT;
    return c->esr[1]==UINT64_MAX ? ARM64_BUDGET : (int)((c->esr[1]>>26)&63);
}

/* ERET is illegal in EL0, so unpacking must never be reached. */
void cpu_unpack_spsr(CPU *c, u32 spsr) {
    (void)spsr;
    cpu_raise_sync(c, esr_make(EC_UNKNOWN, 0), 0);
}

u64 gt_count(CPU *c, bool virt) { (void)virt; return c->icount; }
__attribute__((weak)) void tlb_flush_all(void) {}
/* The execution lock covers each compiled CASP16 operation. */
void casp16_mutex_lock(void) {}
void casp16_mutex_unlock(void) {}
