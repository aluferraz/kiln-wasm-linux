/* Native harness for the userspace page mapper and CPU fault interface. */
#include "../pages.h"
#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

static CPU cpu;
static unsigned faults;

void cpu_raise_sync(CPU *c, u64 syndrome, u64 va) {
    assert(c == &cpu);
    ++faults;
    c->esr[1] = syndrome;
    c->far[1] = va;
}

static void expect_fault(unsigned ec, u64 va, bool write) {
    assert(faults == 1);
    assert((cpu.esr[1] >> 26) == ec);
    assert(((cpu.esr[1] >> 6) & 1) == write);
    assert(cpu.far[1] == va);
    faults = 0;
}

static void boundaries(void) {
    assert(!map_pages(0, PAGE, R));
    assert(!map_pages(PAGE + 1, PAGE, R));
    assert(!map_pages(PAGE, 0, W));
    assert(!map_pages(TOP, PAGE, R));
    assert(!map_pages(TOP - PAGE, PAGE + 1, R));
    assert(!map_pages(PAGE, UINT64_MAX, R));
    assert(unmap_pages(1, PAGE) == -EINVAL);
    assert(unmap_pages(PAGE, PAGE) == 0);
    assert(map_pages(3*PAGE, PAGE, 0));
    assert(find_gap(PAGE,2*PAGE)==PAGE);
    assert(find_gap(PAGE,3*PAGE)==4*PAGE);
    assert(find_gap(TOP-PAGE,2*PAGE)==0);
    assert(unmap_pages(3*PAGE,PAGE)==0);
    const u64 bases[] = { PAGE, PAGE + (1ull<<21), PAGE + (1ull<<30),
                          PAGE + (1ull<<39), TOP - PAGE };
    for (unsigned i = 0; i < sizeof bases/sizeof *bases; ++i) {
        assert(map_pages(bases[i], PAGE, R|W));
        assert(mem_write(&cpu, bases[i]+PAGE-1, 1, i+1));
    }
    for (unsigned i = 0; i < sizeof bases/sizeof *bases; ++i) {
        u64 x;
        assert(mem_read(&cpu, bases[i]+PAGE-1, 1, &x) && x == i+1);
        assert(unmap_pages(bases[i], PAGE) == 0);
    }
}

static void discard(void) {
    const u64 base = 0x800000;
    u64 value;
    assert(map_pages(base, PAGE, R|W|ANON_PAGE));
    assert(map_pages(base+PAGE, PAGE, R|W));
    assert(mem_write(&cpu, base, 4, 1));
    assert(mem_write(&cpu, base+PAGE, 4, 2));
    assert(advise_pages(base+1, PAGE, 4) == -EINVAL);
    assert(advise_pages(base, PAGE*2, 4) == -EOPNOTSUPP);
    assert(mem_read(&cpu, base, 4, &value) && value==1);
    assert(mem_read(&cpu, base+PAGE, 4, &value) && value==2);
    assert(protect_pages(base, PAGE, R|X));
    assert(advise_pages(base, PAGE, 4)==0);
    assert(mem_read(&cpu, base, 4, &value) && value==0);
    assert(!mem_host_ptr(&cpu, base, 4, ACC_WRITE));
    assert(mem_host_ptr(&cpu, base, 4, ACC_EXEC));
    assert(unmap_pages(base, PAGE*2)==0);
}

static void permissions(void) {
    const u64 base = 0x400000;
    assert(map_pages(base, PAGE, R|W));
    assert(!protect_pages(base, PAGE*2, 0));
    assert(mem_write(&cpu, base, 4, 0xd4000001));
    u32 insn;
    assert(!mem_ifetch(&cpu, base, &insn));
    assert((cpu.esr[1] & 63) == FSC_PERM_L3);
    expect_fault(EC_IABORT_LOWER, base, false);
    assert(protect_pages(base, PAGE, X));
    assert(mem_ifetch(&cpu, base, &insn) && insn == 0xd4000001);
    assert(!mem_ifetch(&cpu, base+2, &insn));
    expect_fault(EC_PC_ALIGN, base+2, false);
    u64 x;
    assert(!mem_read(&cpu, base, 1, &x));
    expect_fault(EC_DABORT_LOWER, base, false);
    assert(!mem_write(&cpu, base, 4, 0));
    expect_fault(EC_DABORT_LOWER, base, true);
    assert(mem_host_ptr(&cpu, base, 4, ACC_EXEC));
    assert(!mem_host_ptr(&cpu, base, 4, ACC_WRITE));
    assert(!copyin(&x, base, 4));
    assert(!copyout(base, &x, 4));
    assert(protect_pages(base, PAGE, 0));
    assert(!mem_host_ptr(&cpu, base, 4, ACC_EXEC));
    assert(protect_pages(base, PAGE, R));
    assert(mem_read(&cpu, base, 4, &x) && x == 0xd4000001);
    assert(unmap_pages(base, PAGE) == 0);
    assert(!mem_read(&cpu, base, 4, &x));
    expect_fault(EC_DABORT_LOWER, base, false);
    assert(map_pages(base, PAGE, R));
    assert(mem_read(&cpu, base, 8, &x) && x == 0);
    assert(unmap_pages(base, PAGE) == 0);
}

static void crossing(void) {
    const u64 edge = 1ull<<39;
    assert(map_pages(edge-PAGE, 2*PAGE, R|W));
    assert(mem_host_ptr(&cpu, edge-8, 8, ACC_WRITE));
    assert(!mem_host_ptr(&cpu, edge-8, 9, ACC_WRITE));
    const u64 pattern = 0xf1e2d3c4b5a69788ull;
    for (unsigned n = 1; n <= 8; n *= 2) {
        u64 x = UINT64_MAX;
        assert(mem_write(&cpu, edge-1, n, pattern));
        assert(mem_read(&cpu, edge-1, n, &x));
        assert(x == (pattern & (UINT64_MAX >> (64-8*n))));
    }
    V128 data = {.d={pattern, ~pattern}}, result;
    assert(mem_write128(&cpu, edge-7, &data));
    assert(mem_read128(&cpu, edge-7, &result));
    assert(!memcmp(&data, &result, sizeof data));
    char path[4096];
    assert(copyout(edge-1, "/bin/sh", 8));
    assert(readpath(path,edge-1) == path && !strcmp(path,"/bin/sh"));
    memset(path, 'x', sizeof path);
    assert(copyout(edge-1, path, sizeof path));
    assert(!readpath(path,edge-1));
    assert(protect_pages(edge, PAGE, R));
    assert(!mem_write128(&cpu, edge-7, &data));
    expect_fault(EC_DABORT_LOWER, edge, true);
    assert((cpu.esr[1] & 63) == FSC_PERM_L3);
    assert(!copyout(edge-7, &data, 16));
    assert(copyin(&result, edge-7, 16));
    assert(!memcmp(&data, &result, 6) && result.b[6] == 'x');
    assert(unmap_pages(edge, PAGE) == 0);
    assert(!copyin(&result, edge-7, 16));
    assert(!readpath(path, edge-1));
    assert(!mem_read128(&cpu, edge-7, &result));
    expect_fault(EC_DABORT_LOWER, edge, false);
    assert((cpu.esr[1] & 63) == FSC_TRANS_L3);
    assert(!mem_write(&cpu, edge-1, 8, pattern));
    expect_fault(EC_DABORT_LOWER, edge, true);
    assert((cpu.esr[1] & 63) == FSC_TRANS_L3);
    assert(copyin(path, edge-1, 1) && path[0] == 'x');
    assert(unmap_pages(edge-PAGE, PAGE) == 0);
}

static void multipage(void) {
    const u64 base = 0x81000000;
    u8 source[3*PAGE], dest[3*PAGE];
    memset(source, 0x91, sizeof source);
    memset(dest, 0xaa, sizeof dest);
    assert(map_pages(base, sizeof source, R|W));
    assert(protect_pages(base+2*PAGE, PAGE, 0));
    assert(!copyout(base, source, sizeof source));
    assert(!copyin(dest, base, sizeof dest));
    for (size_t i=0;i<sizeof dest;i++)assert(dest[i] == 0xaa);
    assert(protect_pages(base+2*PAGE, PAGE, R|W));
    assert(copyin(dest, base, sizeof dest));
    for (size_t i=0;i<sizeof dest;i++)assert(dest[i] == 0);
    assert(copyout(base+17, source, sizeof source-17));
    assert(copyin(dest+17, base+17, sizeof dest-17));
    assert(!memcmp(dest+17, source, sizeof source-17));
    assert(unmap_pages(base, sizeof source) == 0);
}

// Each 1 GiB stride forces at least two fresh tables. Verify that exhausting
// the table budget neither changes existing permissions nor leaks capacity.
static void sparse(void) {
    const u64 stride = 1ull<<30;
    unsigned previous = 0;
    for(unsigned round=0;round<2;round++){
        unsigned count=0;
        while(count<4096 && map_pages((count+1)*stride, PAGE, R|W))count++;
        assert(count>1 && count<4096);
        if(round)assert(count == previous);
        previous=count;
        assert(mem_write(&cpu, stride, 1, 42));
        assert(!map_pages(count*stride, 8*1024*1024, 0));
        u64 x;
        assert(mem_read(&cpu, stride, 1, &x) && x==42);
        assert(mem_write(&cpu, count*stride, 1, 42));
        assert(!protect_pages(count*stride+PAGE, PAGE, R));
        for(unsigned i=1;i<=count;i++)assert(unmap_pages(i*stride, PAGE)==0);
    }
}

static void inaccessible_reservations(void) {
    const u64 base=0x1000000000ULL, span=32ULL<<30, middle=base+span/2;
    u64 value;
    assert(!reserve_pages(0,span));
    assert(!reserve_pages(TOP-PAGE,span));
    assert(reserve_pages(base,span));
    assert(!reserve_pages(base+PAGE,PAGE));
    assert(find_gap(base,PAGE)==base+span);
    assert(find_gap(base-PAGE,2*PAGE)==base+span);
    assert(!mem_read(&cpu,middle,1,&value));
    assert((cpu.esr[1]&63)==FSC_PERM_L3);
    expect_fault(EC_DABORT_LOWER,middle,false);
    assert(protect_pages(middle,2*PAGE,R|W));
    assert(mem_write(&cpu,middle,1,53));
    assert(protect_pages(middle,PAGE,0));
    assert(!mem_read(&cpu,middle,1,&value));
    expect_fault(EC_DABORT_LOWER,middle,false);
    assert(protect_pages(middle,PAGE,R));
    assert(mem_read(&cpu,middle,1,&value)&&value==53);
    assert(unmap_pages(middle+PAGE,PAGE)==0);
    assert(find_gap(base,PAGE)==middle+PAGE);
    assert(find_gap(base,2*PAGE)==base+span);
    assert(!protect_pages(middle,3*PAGE,R|W));
    assert(!mem_write(&cpu,middle,1,0));
    expect_fault(EC_DABORT_LOWER,middle,true);
    assert(reserve_pages(middle+PAGE,PAGE));
    assert(unmap_pages(base,span)==0);
    assert(find_gap(base,span)==base);
    assert(!mem_read(&cpu,middle,1,&value));
    assert((cpu.esr[1]&63)==FSC_TRANS_L3);
    expect_fault(EC_DABORT_LOWER,middle,false);
    assert(map_pages(middle,PAGE,R));
    assert(!reserve_pages(base,span));
    assert(find_gap(base,span)==middle+PAGE);
    assert(unmap_pages(middle,PAGE)==0);
}

static void capacity(void) {
    const u64 size=4096ull*1024*1024;
    assert(map_pages(PAGE, size, 0));
    assert(!map_pages(size+PAGE, PAGE, R));
    assert(map_pages(PAGE, PAGE, R));
    assert(unmap_pages(PAGE, PAGE)==0);
    assert(map_pages(size+PAGE, PAGE, R));
    assert(unmap_pages(2*PAGE, size)==0);
}

// These two 2 MiB regions collide in the leaf cache. Remapping or
// pruning one must never expose the other's contents or permissions.
static void leaf_collision(void) {
    const u64 a=PAGE, b=(257ULL<<21)+PAGE;
    for(unsigned i=0;i<32;i++){
        assert(map_pages(a,PAGE,R|W));
        assert(map_pages(b,PAGE,R|W));
        u64 v;
        assert(mem_read(&cpu,a,8,&v)&&v==0);
        assert(mem_write(&cpu,a,8,11));
        assert(mem_write(&cpu,b,8,19));
        assert(mem_read(&cpu,a,8,&v)&&v==11);
        assert(unmap_pages(b,PAGE)==0);
        assert(!mem_host_ptr(&cpu,b,8,ACC_READ));
        assert(mem_read(&cpu,a,8,&v)&&v==11);
        assert(unmap_pages(a,PAGE)==0);
        assert(!mem_host_ptr(&cpu,a,8,ACC_READ));
    }
}

int main(void) {
    leaf_collision();
    boundaries();
    discard();
    permissions();
    crossing();
    multipage();
    sparse();
    inaccessible_reservations();
    capacity();
    assert(!faults);
    puts("ARM64 page mapper passed");
    return 0;
}
