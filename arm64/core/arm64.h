#ifndef ARM64_BRIDGE_H
#define ARM64_BRIDGE_H
#include "mmu.h"
#include "esr.h"

/* Zero CPU before first use. Reset keeps c->m, clears all registers and starts
 * at EL0. GPRs use reg_x/set_x, SP is sp_el[0], TLS is tpidr[0]. */
void arm64_reset(CPU *c, u64 entry, u64 sp);
enum { ARM64_BUDGET = -1, ARM64_HALT = -2 };
/* Returns an EC_* exception class (including EC_UNKNOWN=0), ARM64_BUDGET
 * or ARM64_HALT. SVC advances PC. Faults keep PC on the faulting instruction.
 * Check esr[1] and far[1] on exception. Use budget=1 for single stepping. */
int arm64_run(CPU *c, u32 budget);
#endif
