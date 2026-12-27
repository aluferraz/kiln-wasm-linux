/* One RAM page for a CPU-only smoke test. No host syscall implementation. */
#include "arm64.h"
#include <string.h>
static _Alignas(16) u8 ram[4096];
void *mem_host_ptr(CPU *c, u64 va, unsigned n, AccType acc) {
    (void)c; (void)acc;
    if (va >= sizeof ram || n > sizeof ram - va) return NULL;
    return ram + va;
}
static bool transfer(CPU *c, u64 va, unsigned n, void *v, AccType acc) {
    void *p = mem_host_ptr(c, va, n, acc);
    if (!p) {
        unsigned ec = acc == ACC_EXEC ? EC_IABORT_LOWER : EC_DABORT_LOWER;
        cpu_raise_sync(c, esr_make(ec, iss_dabort(acc == ACC_WRITE, FSC_TRANS_L3)), va);
        return false;
    }
    if (acc == ACC_WRITE) memcpy(p, v, n);
    else memcpy(v, p, n);
    return true;
}
bool mem_read(CPU *c, u64 va, unsigned n, u64 *v) {
    *v = 0;
    return transfer(c, va, n, v, ACC_READ);
}
bool mem_write(CPU *c, u64 va, unsigned n, u64 v) {
    return transfer(c, va, n, &v, ACC_WRITE);
}
bool mem_read128(CPU *c, u64 va, V128 *v) {
    return transfer(c, va, 16, v, ACC_READ);
}
bool mem_write128(CPU *c, u64 va, const V128 *v) {
    return transfer(c, va, 16, (void *)v, ACC_WRITE);
}
bool mem_ifetch(CPU *c, u64 va, u32 *v) {
    return transfer(c, va, 4, v, ACC_EXEC);
}

int main(void) {
    CPU cpu = {0};
    const u32 program[] = {
        0xd2800180, 0xd2801001, 0xf9000020, /* mov x0,12; mov x1,128; str x0,[x1] */
        0xc85f7c22, 0x91001c42, 0xc8037c22, /* ldxr x2,[x1]; add x2,x2,7; stxr w3,x2,[x1] */
        0xf9400024, 0x9e620080, 0x1e602801, /* ldr x4,[x1]; scvtf d0,x4; fadd d1,d0,d0 */
        0x9e780020, 0x4f00e482, 0x4e228442, /* fcvtzs x0,d1; movi v2.16b,4; add v2.16b,v2.16b,v2.16b */
        0x0e073c44, 0x8b040000, 0xd2800ba8, /* umov w4,v2.b[3]; add x0,x0,x4; mov x8,93 */
        0xd4000001 /* svc 0 */
    };
    memcpy(ram, program, sizeof program);
    arm64_reset(&cpu, 0, sizeof ram);
    if (arm64_run(&cpu, 1) != ARM64_BUDGET || cpu.pc != 4 || cpu.x[0] != 12) return 1;
    if (arm64_run(&cpu, 32) != EC_SVC64 || cpu.pc != sizeof program) return 2;
    if (cpu.x[0] != 46 || cpu.x[8] != 93 || cpu.x[3] != 0) return 3;
    if (arm64_run(&cpu, 1) != EC_UNKNOWN || cpu.pc != sizeof program) return 4;
    cpu.pc = sizeof ram;
    if (arm64_run(&cpu, 1) != EC_IABORT_LOWER || cpu.far[1] != sizeof ram) return 5;
    return 0;
}
