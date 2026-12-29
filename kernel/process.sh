#!/bin/sh
set -eu
# Publish the executable descriptor after begin_new_exec assigns it.
sed -i '/current->mm->context.exec_args->secureexec = bprm->secureexec;/a\	current->mm->context.exec_args->execfd = bprm->execfd;' arch/wasm/kernel/binfmt_wasm.c
# The current task's Wasm argument blob also lives outside the native VMA.
sed -i '/^#ifdef CONFIG_WASM$/ {n;s/if (mm != current->mm) {/if (mm->context.strings) {/;}' fs/proc/base.c
cp /sv48.c arch/wasm/kernel/sv48.c
echo 'obj-$(CONFIG_MMU) += sv48.o' >> arch/wasm/kernel/Makefile
sed -i '/^__SYSCALL(__NR_guest_mm,/a\#define __NR_kiln_sv48 (__NR_arch_specific_syscall + 10)\n__SYSCALL(__NR_kiln_sv48, sys_kiln_sv48)' arch/wasm/include/uapi/asm/unistd.h
# This arch hides exports, which would also omit the library functions
# needed by the in-kernel Bluetooth subsystem. Keep their implementations.
sed -i '276s/^#ifndef __DISABLE_EXPORTS/#if !defined(__DISABLE_EXPORTS) || defined(CONFIG_WASM)/' lib/crypto/sha256.c

# Let a parked task yield the host worker. Keep Linux's wait addresses,
# expected values, deadlines and wake operations unchanged.
cat >arch/wasm/include/asm/kiln-waits.h <<'HEADER'
#ifndef KILN_WAITS_H
#define KILN_WAITS_H
extern int __attribute__((import_module("kernel"),import_name("park32")))
kiln_park32(const void *, int, long long);
extern int __attribute__((import_module("kernel"),import_name("park64")))
kiln_park64(const void *, long long, long long);
#endif
HEADER
for unit in kernel/process.c kernel/irq.c kernel/remote_vm.c include/asm/spinlock.h include/asm/mcs_spinlock.h; do
    path=arch/wasm/$unit
    grep -q '__builtin_wasm_memory_atomic_wait' "$path"
    sed -i '1i#include <asm/kiln-waits.h>
s/__builtin_wasm_memory_atomic_wait32/kiln_park32/g
s/__builtin_wasm_memory_atomic_wait64/kiln_park64/g' "$path"
done
