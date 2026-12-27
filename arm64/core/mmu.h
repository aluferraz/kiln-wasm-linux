#ifndef ARM64_MMU_H
#define ARM64_MMU_H
#include "cpu.h"
typedef enum { ACC_READ, ACC_WRITE, ACC_EXEC } AccType;
/* Caller implements these. On access failure raise cpu_raise_sync(c, esr, va)
 * and return false. Scalar loads zero-extend into the result. */
bool mem_read(CPU *c, u64 va, unsigned size, u64 *out);
bool mem_write(CPU *c, u64 va, unsigned size, u64 val);
bool mem_read128(CPU *c, u64 va, V128 *out);
bool mem_write128(CPU *c, u64 va, const V128 *val);
bool mem_ifetch(CPU *c, u64 va, u32 *insn);
/* Nonfaulting lookup. Return NULL unless all bytes are contiguous and valid
 * for access. Aligned atomic operations need an actual pointer. */
void *mem_host_ptr(CPU *c, u64 va, unsigned size, AccType access);
void tlb_flush_all(void);
#endif
