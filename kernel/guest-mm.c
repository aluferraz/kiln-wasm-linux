// SPDX-License-Identifier: GPL-2.0
/* Private Wasm syscall for the interpreter's Linux-managed backing pages.
 * User buffers live in the Wasm instance, distinct from Linux VM addresses.
 * The range belongs solely to current->mm and follows Linux fork/exec rules.
 */
#include <linux/mm.h>
#include <linux/mman.h>
#include <linux/sched.h>
#include <linux/sizes.h>
#include <linux/slab.h>
#include <linux/syscalls.h>
#include <linux/uaccess.h>

#define GUEST_BASE 0x30000000UL
#define GUEST_SIZE SZ_512M

enum guest_op { GUEST_MAP, GUEST_LOAD, GUEST_STORE, GUEST_DISCARD };

SYSCALL_DEFINE4(guest_mm, unsigned int, op, void __user *, buffer,
		unsigned long, offset, unsigned long, size)
{
	struct mm_struct *mm = current->mm;
	unsigned long addr;
	struct vm_area_struct *vma;
	void *page;
	int rc = 0;

	BUILD_BUG_ON(PAGE_SIZE != SZ_4K);
	if (!mm)
		return -EINVAL;
	if (op == GUEST_MAP) {
		addr = vm_mmap(NULL, GUEST_BASE, GUEST_SIZE,
			       PROT_READ | PROT_WRITE,
			       MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE |
			       MAP_FIXED_NOREPLACE,
			       0);
		if (IS_ERR_VALUE(addr))
			return (long)addr;
		if (addr != GUEST_BASE) {
			vm_munmap(addr, GUEST_SIZE);
			return -ENOMEM;
		}
		return 0;
	}
	if (op > GUEST_DISCARD || offset >= GUEST_SIZE ||
	    !size || size > GUEST_SIZE - offset)
		return -EINVAL;

	/* Check the reservation before GUP, which otherwise may attempt to
	 * expand the program stack on an unmapped address. The Wasm ABI has
	 * no mmap/munmap/mremap syscalls, and GUP checks permissions again. */
	addr = GUEST_BASE + offset;
	mmap_read_lock(mm);
	vma = vma_lookup(mm, addr);
	if (!vma || addr + size > vma->vm_end || !vma_is_anonymous(vma) ||
	    (vma->vm_flags & VM_SHARED))
		rc = -EFAULT;
	else if (!(vma->vm_flags & (op == GUEST_LOAD ? VM_READ : VM_WRITE)))
		rc = -EACCES;
	mmap_read_unlock(mm);
	if (rc)
		return rc;

	if (op == GUEST_DISCARD) {
		if (!PAGE_ALIGNED(offset) || !PAGE_ALIGNED(size))
			return -EINVAL;
		return do_madvise(mm, addr, size, MADV_DONTNEED);
	}

	if (size > PAGE_SIZE)
		return -EINVAL;
	if (!buffer || !access_ok(buffer, size))
		return -EFAULT;
	page = kmalloc(size, GFP_KERNEL);
	if (!page)
		return -ENOMEM;
	if (op == GUEST_STORE) {
		if (copy_from_user(page, buffer, size) ||
		    access_remote_vm(mm, addr, page, size, FOLL_WRITE) != size)
			rc = -EFAULT;
	} else {
		if (access_remote_vm(mm, addr, page, size, 0) != size ||
		    copy_to_user(buffer, page, size))
			rc = -EFAULT;
	}
	kfree(page);
	return rc;
}
