// Linux 4 KiB pages provide backing storage. A guest Wasm module cannot
// dereference a virtual address in the kernel's linear memory directly.
// Use a bounded second-chance cache with explicit fills and writeback.
#ifdef __wasm__
#include <sys/syscall.h>
#include <unistd.h>
enum { KILN_PAGES = 253 };
// Small utilities retain a 1 MiB working set. GUI applications fault
// thousands of pages just to initialize the toolkit and language runtime.
static unsigned cache_pages = 256;
static u8 (*frame)[4096];
static Page **owner;
static unsigned hand;
static u32 allocated[MAX_PAGES / 32];
static unsigned next_word;
static bool paging;
static bool private_files;

static bool kernel_io(unsigned operation, void *buffer, u32 offset) {
  return syscall(KILN_PAGES, operation, buffer, offset, 4096) == 0;
}
bool start_paging(void) {
  const char *mode = getenv("KILN_PRIVATE_FILE_MAP");
  private_files = mode && !strcmp(mode, "1");
  const char *size = getenv("KILN_CACHE_MIB");
  if (size) {
    char *end;
    unsigned long mib = strtoul(size, &end, 10);
    if (!*end && mib >= 1 && mib <= 64) cache_pages = mib * 256;
  }
  frame = malloc(cache_pages * sizeof *frame);
  owner = calloc(cache_pages, sizeof *owner);
  if (!frame || !owner) return false;
  paging = syscall(KILN_PAGES, 0, 0, 0, 0) == 0 && syscall(254,0,0,0,0,0,0)==0;
  return paging;
}
static bool writeback(Page *p) {
  if (p->dirty && !p->shared) {
    if (sv48(3,p,(uintptr_t)p->data,0,PAGE))
      return false;
    p->dirty = false;
  }
  return true;
}
bool flush_pages(void) {
  for (unsigned i = 0; i < cache_pages; i++) {
    Page *p = owner[i];
    if (p && !writeback(p))
      return false;
  }
  return true;
}
static void forget(Page *p) {
  if (p->data)
    owner[((uintptr_t)p->data - (uintptr_t)frame) / 4096] = NULL;
  if (p->slot) {
    unsigned slot = p->slot - 1;
    // If the kernel cannot drop the page, never issue this slot again.
    // unmap_pages already returned private file runs to anonymous memory.
    if ((p->unbound || !sv48(4,p,0,0,0)) && (p->file_private || (p->shared ?
        !syscall(254,7,slot,1,0,0,0) : kernel_io(3, NULL, slot * 4096))))
      allocated[slot / 32] &= ~(1u << (slot % 32));
  }
}
static unsigned reserve(void) {
  for (unsigned n = 0; n < MAX_PAGES / 32; n++) {
    u32 bits = ~allocated[next_word];
    if (bits) {
      unsigned bit = __builtin_ctz(bits);
      allocated[next_word] |= 1u << bit;
      return 1 + next_word * 32 + bit;
    }
    next_word = (next_word + 1) % (MAX_PAGES / 32);
  }
  return 0;
}
static bool fault(Page *p) {
  if (!paging)
    return false;
  if(p->unbound){
    if(!bind_slot(p))return false;
    p->unbound=false;
  }
  if(!p->slot){
    p->slot=reserve();
    if(!p->slot)return false;
    if(!bind_slot(p)){
      unsigned i=p->slot-1;
      allocated[i/32]&=~(1u<<(i%32));
      p->slot=0;
      return false;
    }
  }
  for (unsigned n = 0; n < cache_pages * 2; n++) {
    unsigned i = hand++ % cache_pages;
    Page *old = owner[i];
    if (old) {
      if (old->pin)
        continue;
      if (old->recent) {
        old->recent = false;
        continue;
      }
      if (!writeback(old))
        return false;
      old->data = NULL;
      owner[i] = NULL;
    }
    if (sv48(2,p,(uintptr_t)frame[i],0,PAGE))
      return false;
    owner[i] = p;
    p->data = frame[i];
    return true;
  }
  return false;
}
#else
// Host-only sanitizer tests have no Wasm Linux syscall bridge.
bool start_paging(void) { return true; }
bool flush_pages(void) { return true; }
static bool writeback(Page *p){return true;}
static void forget(Page *p) { free(p->data); }
static bool fault(Page *p) { return (p->data = calloc(1, PAGE)) != NULL; }
#endif
