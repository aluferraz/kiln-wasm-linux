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

int arm64_run(CPU *c, u32 budget) {
    int reason = ARM64_BUDGET;
    c->esr[1] = UINT64_MAX;
    while (budget--) {
        if (cpu_step(c) == STEP_HALT) {
            reason = ARM64_HALT;
            break;
        }
        /* EL0 wait hints may return immediately on this cooperative CPU. */
        c->halted = false;
        if (c->esr[1] != UINT64_MAX) {
            reason = (int)((c->esr[1] >> 26) & 63);
            break;
        }
    }
    fpsr_sync(c);
    return reason;
}

/* ERET is illegal in EL0, so unpacking must never be reached. */
void cpu_unpack_spsr(CPU *c, u32 spsr) {
    (void)spsr;
    cpu_raise_sync(c, esr_make(EC_UNKNOWN, 0), 0);
}

u64 gt_count(CPU *c, bool virt) { (void)virt; return c->icount; }
__attribute__((weak)) void tlb_flush_all(void) {}
/* No simultaneous guest CPUs. CASP16 executes within a single cpu_step. */
void casp16_mutex_lock(void) {}
void casp16_mutex_unlock(void) {}
