// Sparse 48-bit user address space, one per interpreter process.
// Each 9-bit index selects a table or leaf. Page data is allocated on first use.
#include "pages.h"
#include "esr.h"
#include <errno.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  u8 *data;
  u32 slot;
  u8 perm;
  bool recent, dirty, pin;
} Page;
typedef struct Table {
  unsigned used; // Nonempty child slots or mapped pages, including PROT_NONE.
  union {
    struct Table *child[512];
    Page leaf[512];
  };
} Table;

static Table root;
enum { VALID = 8, MAX_PAGES = 131072, TABLE_BYTES = 16 * 1024 * 1024 };
static size_t mapped, tables = 1; // Include the static root.

#include "cache.inc"

static Table *find_leaf(u64 va, bool create) {
  if (va >= TOP)
    return NULL;
  Table *t = &root;
  for (int shift = 39; shift > 12; shift -= 9) {
    Table **slot = &t->child[(va >> shift) & 511];
    if (!*slot) {
      if (!create || tables >= TABLE_BYTES / sizeof(Table))
        return NULL;
      *slot = calloc(1, sizeof(Table));
      if (!*slot)
        return NULL;
      tables++;
      t->used++;
    }
    t = *slot;
  }
  return t;
}

static Page *find_page(u64 va) {
  Table *t = find_leaf(va, false);
  return t ? &t->leaf[(va >> 12) & 511] : NULL;
}

// Reclaim an empty leaf and any now-empty ancestors. Also handles incomplete
// paths left behind when allocating a new table fails.
static void prune(Table *t, u64 va, unsigned shift) {
  Table **slot = &t->child[(va >> shift) & 511];
  if (!*slot)
    return;
  if (shift > 21)
    prune(*slot, va, shift - 9);
  if (!(*slot)->used) {
    free(*slot);
    *slot = NULL;
    t->used--;
    tables--;
  }
}

static bool range(u64 addr, u64 n) {
  return addr >= PAGE && addr < TOP && !(addr % PAGE) && n && n <= TOP - addr &&
         n <= MAX_PAGES * PAGE;
}

// Never treat a PROT_NONE reservation as empty.
u64 find_gap(u64 start, u64 length) {
  if (!range(start, length))
    return 0;
  u64 base = start;
  for (u64 cursor = start; cursor < base + length; cursor += PAGE) {
    Page *p = find_page(cursor);
    if (p && p->perm) {
      base = cursor + PAGE;
      if (base > TOP - length)
        return 0;
    }
  }
  return base;
}

bool map_pages(u64 base, u64 n, unsigned prot) {
  if (!range(base, n))
    return false;
  size_t pages = 0;
  for (u64 a = base; a < base + n; a += PAGE) {
    Table *t = find_leaf(a, true);
    if (t && !t->leaf[(a >> 12) & 511].perm)
      pages++;
    if (!t || mapped + pages > MAX_PAGES) {
      // No permissions have changed yet. Visit each 2 MiB leaf once.
      const u64 span = 512 * PAGE;
      for (u64 b = base & ~(span - 1); b <= a; b += span)
        prune(&root, b, 39);
      return false;
    }
  }
  for (u64 a = base; a < base + n; a += PAGE) {
    Table *t = find_leaf(a, false);
    Page *p = &t->leaf[(a >> 12) & 511];
    if (!p->perm)
      t->used++;
    p->perm = VALID | (prot & 7);
  }
  mapped += pages;
  return true;
}

bool protect_pages(u64 base, u64 n, unsigned prot) {
  if (!range(base, n))
    return false;
  for (u64 a = base; a < base + n; a += PAGE) {
    Page *p = find_page(a);
    if (!p || !p->perm)
      return false;
  }
  for (u64 a = base; a < base + n; a += PAGE)
    find_page(a)->perm = VALID | (prot & 7);
  return true;
}

int unmap_pages(u64 base, u64 n) {
  if (!range(base, n))
    return -EINVAL;
  for (u64 a = base; a < base + n; a += PAGE) {
    Table *t = find_leaf(a, false);
    if (!t)
      continue;
    Page *p = &t->leaf[(a >> 12) & 511];
    if (p->perm) {
      forget(p);
      *p = (Page){0};
      mapped--;
      if (!--t->used)
        prune(&root, a, 39);
    }
  }
  return 0;
}

// NULL cpu is a non-faulting probe or a syscall copy. Report the first
// inaccessible byte and distinguish a missing mapping from a permission fault.
static u8 *lookup(CPU *cpu, u64 a, unsigned perm) {
  Page *p = find_page(a);
  unsigned status;
  if (!p || !p->perm)
    status = FSC_TRANS_L3;
  else if (!(p->perm & perm))
    status = FSC_PERM_L3;
  else {
    if (p->data || fault(p)) {
      p->recent = true;
      if (perm == W)
        p->dirty = true;
      return p->data + (a % PAGE);
    }
    status = FSC_EXTERNAL;
  }
  if (cpu)
    cpu_raise_sync(
        cpu, esr_make(perm == X ? EC_IABORT_LOWER : EC_DABORT_LOWER, iss_dabort(perm == W, status)),
        a);
  return NULL;
}

static bool transfer(CPU *cpu, u64 a, void *buf, size_t len, unsigned perm) {
  if (!len)
    return true;
  u8 *ptr = lookup(cpu, a, perm);
  if (!ptr)
    return false;
  size_t n = PAGE - (a % PAGE);
  // Pin cross-page ranges during the preflight, including the first
  // frame, so cache replacement cannot invalidate a staged transfer.
  if (len > n) {
    const u64 first = DOWN(a);
    u64 b = first;
    while (b < a + len) {
      if (!lookup(cpu, b == first ? a : b, perm)) {
        for (u64 old = first; old < b; old += PAGE)
          find_page(old)->pin = false;
        return false;
      }
      find_page(b)->pin = true;
      b += PAGE;
    }
    for (u64 old = first; old < b; old += PAGE)
      find_page(old)->pin = false;
  }
  for (;;) {
    if (n > len)
      n = len;
    if (perm == W)
      memcpy(ptr, buf, n);
    else
      memcpy(buf, ptr, n);
    len -= n;
    if (!len)
      return true;
    a += n;
    buf = (u8 *)buf + n;
    ptr = find_page(a)->data;
    n = PAGE;
  }
}

bool copyin(void *dst, u64 src, size_t n) { return transfer(NULL, src, dst, n, R); }
bool copyout(u64 dst, const void *src, size_t n) { return transfer(NULL, dst, (void *)src, n, W); }
char *readpath(char *dst, u64 src) {
  for (int i = 0; i < 4096; i++) {
    if (!copyin(dst + i, src + i, 1))
      return NULL;
    if (!dst[i])
      return dst;
  }
  return NULL;
}

bool mem_read(CPU *c, u64 a, unsigned n, u64 *v) {
  *v = 0;
  return n <= 8 && transfer(c, a, v, n, R);
}
bool mem_write(CPU *c, u64 a, unsigned n, u64 v) { return n <= 8 && transfer(c, a, &v, n, W); }
bool mem_read128(CPU *c, u64 a, V128 *v) { return transfer(c, a, v, 16, R); }
bool mem_write128(CPU *c, u64 a, const V128 *v) { return transfer(c, a, (void *)v, 16, W); }
bool mem_ifetch(CPU *c, u64 a, u32 *v) {
  if (a % 4) {
    cpu_raise_sync(c, esr_make(EC_PC_ALIGN, 0), a);
    return false;
  }
  return transfer(c, a, v, 4, X);
}
void *mem_host_ptr(CPU *c, u64 a, unsigned n, AccType type) {
  (void)c;
  if (!n || n > PAGE - a % PAGE)
    return NULL;
  return lookup(NULL, a, type == ACC_WRITE ? W : type == ACC_READ ? R : X);
}
