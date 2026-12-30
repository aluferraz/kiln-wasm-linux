// SPDX-License-Identifier: GPL-2.0
/*
 * Four 512-entry levels in per-mm anonymous pages. Logical PPNs at leaf
 * level index the process's backing reservation, not host addresses. Both
 * tables and private backing participate in Linux's normal fork/COW path.
 * The wasm32 kernel's direct map remains separate from this address space.
 */
#include <linux/file.h>
#include <linux/fs.h>
#include <linux/magic.h>
#include <linux/mm.h>
#include <linux/mman.h>
#include <linux/mutex.h>
#include <linux/syscalls.h>
#include <linux/uaccess.h>

#define TABLE_AREA 0x20000000UL
#define TABLE_BYTES (64UL << 20)
#define PHYSICAL 0x30000000UL
#define RAM_BYTES (1024UL << 20)
#define VALID_BIT 1ULL
#define READ_BIT 2ULL
#define WRITE_BIT 4ULL
#define EXEC_BIT 8ULL
#define USER_BIT 16ULL
#define ACCESS_BIT 64ULL
#define DIRTY_BIT 128ULL
#define ROOT (TABLE_AREA + PAGE_SIZE)
static DEFINE_MUTEX(walk_lock);

static int pte_rw(unsigned long addr, u64 *entry, bool write)
{
	if (addr < TABLE_AREA || addr > TABLE_AREA + TABLE_BYTES - 8)
		return -EFAULT;
	return access_remote_vm(current->mm, addr, entry, 8, write ? FOLL_WRITE : 0) == 8 ? 0 : -EFAULT;
}

static int sv_walk(u64 va, bool create, unsigned long *leaf)
{
	unsigned long table = ROOT;
	unsigned int shift;

	for (shift = 39; shift > 12; shift -= 9) {
		unsigned long ptr = table + (((va >> shift) & 511) << 3);
		u64 pte;

		if (pte_rw(ptr, &pte, false))
			return -EFAULT;
		if (!pte && create) {
			u64 next;

			if (pte_rw(TABLE_AREA, &next, false))
				return -EFAULT;
			if (next >= TABLE_BYTES / PAGE_SIZE - 2)
				return -ENOMEM;
			next++;
			if (pte_rw(TABLE_AREA, &next, true))
				return -EFAULT;
			pte = ((next + 1) << 10) | VALID_BIT;
			if (pte_rw(ptr, &pte, true))
				return -EFAULT;
		}
		if ((pte & 0x3ff) != VALID_BIT || (pte >> 10) >= TABLE_BYTES / PAGE_SIZE)
			return -EFAULT;
		table = TABLE_AREA + ((pte >> 10) << PAGE_SHIFT);
	}
	*leaf = table + (((va >> 12) & 511) << 3);
	return 0;
}

static int rebind(unsigned int op, unsigned int first, unsigned int count,
                  int fd, unsigned int pgoff, unsigned int prot)
{
	struct file *file = NULL;
	unsigned long flags = MAP_FIXED | MAP_NORESERVE;
	unsigned long addr, result;

	if (!count || first >= RAM_BYTES/PAGE_SIZE || count > RAM_BYTES/PAGE_SIZE-first)
		return -EINVAL;
	addr = PHYSICAL + first * PAGE_SIZE;
	if (op == 6 || op == 9) {
		if (op == 9 && (fd < 0 || !current->mm->context.kiln_translator))
			return -EOPNOTSUPP;
		flags |= op == 6 ? MAP_SHARED : MAP_PRIVATE;
		if (fd >= 0) {
			file = fget(fd);
			if (!file)
				return -EBADF;
			if (!S_ISREG(file_inode(file)->i_mode)) {
				fput(file);
				return -ENODEV;
			}
			if (op == 9) {
				/* A cached private page must remain valid after close.
				 * Only immutable distro data (also via overlayfs) qualifies.
				 * Actual ARM permissions are checked by the Sv48 PTE.
				 * The backing VMA permits Linux COW, never host execution. */
				struct inode *data = d_real_inode(file->f_path.dentry);
				if (!data || !S_ISREG(data->i_mode) ||
				    (data->i_sb->s_magic != EROFS_SUPER_MAGIC_V1 &&
				     data->i_sb->s_magic != SQUASHFS_MAGIC) ||
				    !(file->f_mode & FMODE_READ) || (file->f_mode & FMODE_WRITE) ||
				    (u64)pgoff + count > DIV_ROUND_UP_ULL(i_size_read(data), PAGE_SIZE)) {
					fput(file);
					return -EOPNOTSUPP;
				}
				prot = PROT_READ | PROT_WRITE;
			}
		} else {
			flags |= MAP_ANONYMOUS;
		}
	} else {
		flags |= MAP_PRIVATE | MAP_ANONYMOUS;
		prot = 3;
	}
	result = vm_mmap(file, addr, count*PAGE_SIZE, prot & 3, flags, (u64)pgoff << PAGE_SHIFT);
	if (file)
		fput(file);
	return IS_ERR_VALUE(result) ? (long)result : 0;
}

SYSCALL_DEFINE6(kiln_sv48, unsigned int, op, unsigned int, low, unsigned int, high,
                unsigned int, value, unsigned int, arg, unsigned int, len)
{
	u64 va = ((u64)high << 32) | low, pte, marked;
	unsigned long entry, addr;
	void __user *buf = (void __user *)(unsigned long)value;
	unsigned char small[32], *bounce;
	int rc;

	if (!op) {
		/* Exec may reuse the mm. Never reuse the prior image's hint. */
		mutex_lock(&walk_lock);
		current->mm->context.kiln_leaf_table = 0;
		mutex_unlock(&walk_lock);
		addr = vm_mmap(NULL, TABLE_AREA, TABLE_BYTES, PROT_READ|PROT_WRITE,
		        MAP_PRIVATE|MAP_ANONYMOUS|MAP_NORESERVE|MAP_FIXED_NOREPLACE,0);
		return IS_ERR_VALUE(addr) ? (long)addr : 0;
	}
	if (op == 6 || op == 7 || op == 9)
		return rebind(op,low,high,(int)value,arg,len);
	if (op > 8 || (va >> 48) || !PAGE_ALIGNED(va))
		return -EINVAL;
	mutex_lock(&walk_lock);
	/*
	 * The pinned translator never frees intermediate page tables before
	 * exec. Remember the last leaf table's guest VA, not a page, a PTE
	 * value or permissions. Re-read and validate the actual PTE every
	 * time, including after remap, mprotect, COW and another task's store.
	 * Other Wasm programs can change their own tables and always walk.
	 */
	if (current->mm->context.kiln_translator &&
	    current->mm->context.kiln_leaf_table &&
	    current->mm->context.kiln_leaf_key == va >> 21) {
		entry = current->mm->context.kiln_leaf_table + (((va >> 12) & 511) << 3);
	} else {
		rc = sv_walk(va, op == 1, &entry);
		if (rc)
			goto done;
		if (current->mm->context.kiln_translator) {
			current->mm->context.kiln_leaf_table = entry & PAGE_MASK;
			current->mm->context.kiln_leaf_key = va >> 21;
		}
	}
	rc = pte_rw(entry,&pte,false);
	if (rc)
		goto done;
	if (op == 1 || op == 5) {
		if (value >= RAM_BYTES / PAGE_SIZE || arg > 7) {
			rc = -EINVAL;
			goto done;
		}
		/* A writable Sv48 leaf is also readable. */
		if (arg & 2)
			arg |= 1;
		pte = ((u64)value << 10) | USER_BIT | (arg << 1) | (arg ? VALID_BIT : 0);
		rc = pte_rw(entry,&pte,true);
		goto done;
	}
	if (op == 4) {
		pte = 0;
		rc = pte_rw(entry,&pte,true);
		goto done;
	}
	if (!len || len > PAGE_SIZE || arg > PAGE_SIZE-len || !buf || !access_ok(buf,len)) {
		rc = -EINVAL;
		goto done;
	}
	if ((pte & (VALID_BIT|USER_BIT)) != (VALID_BIT|USER_BIT) ||
	    !(pte & (op == 3 || op == 8 ? WRITE_BIT : (READ_BIT|EXEC_BIT))) || (pte >> 10) >= RAM_BYTES/PAGE_SIZE) {
		rc = -EACCES;
		goto done;
	}
	marked = pte | ACCESS_BIT | (op == 3 || op == 8 ? DIRTY_BIT : 0);
	if (marked != pte && (rc=pte_rw(entry,&marked,true)))
		goto done;
	addr = PHYSICAL + ((pte >> 10) << PAGE_SHIFT) + arg;
	/* Compare and replace while holding the same lock as ordinary guest
	 * transfers. Restart the translated operation if a peer won the race. */
	if (op == 8) {
		u8 pair[32], previous[16];
		if (len > 16 || !access_ok(buf,2*len) || copy_from_user(pair,buf,2*len)
		    || access_remote_vm(current->mm,addr,previous,len,0) != len)
			rc = -EFAULT;
		else if (memcmp(pair,previous,len))
			rc = -EAGAIN;
		else if (access_remote_vm(current->mm,addr,pair+len,len,FOLL_WRITE) != len)
			rc = -EFAULT;
		goto done;
	}
	bounce = len <= sizeof(small) ? small : kmalloc(len, GFP_KERNEL);
	if (!bounce) {
		rc = -ENOMEM;
		goto done;
	}
	if (op == 3) {
		if (copy_from_user(bounce,buf,len) ||
		    access_remote_vm(current->mm,addr,bounce,len,FOLL_WRITE) != len)
			rc = -EFAULT;
	} else if (access_remote_vm(current->mm,addr,bounce,len,0) != len ||
	           copy_to_user(buf,bounce,len))
		rc = -EFAULT;
	if (bounce != small)
		kfree(bounce);
done:
	mutex_unlock(&walk_lock);
	return rc;
}
