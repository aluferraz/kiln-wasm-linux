#include <stdio.h>
#include <sys/resource.h>
// Cooperative, versioned single-thread checkpoints for trusted guest programs.
// Only guest addresses, registers and bytes cross the boundary. The caller
// must authenticate the complete artifact and pin its runtime generation.
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>
extern u64 initial_brk, program_brk, checkpoint_hint;
extern bool checkpoint_thread(u64 *, bool);
extern bool checkpoint_signals(void *, bool);
extern const char *executable;

typedef struct {
  char magic[8];
  u32 size, ranges;
  u64 abi, initial, brk, hint, tid;
  CPU cpu;
  char program[4096];
  u64 signals[280];
  unsigned reservations;

} AppHeader;
typedef struct {
  u64 addr;
  u32 prot, bytes;
} Record;
static bool io_all(FILE *f, void *buf, size_t n, bool save) {
  return save ? fwrite(buf, 1, n, f) == n : fread(buf, 1, n, f) == n;
}
static bool save_table(FILE *f, Table *t, unsigned level) {
  for (unsigned i = 0; i < 512; i++) {
    if (level) {
      if (t->child[i] && !save_table(f, t->child[i], level - 1))
        return false;
      continue;
    }
    Page *p = &t->leaf[i];
    if (!p->perm)
      continue;
    if (p->shared || p->pin)
      return false;
    Record rec = {p->va, (p->perm & 7) | (p->anonymous ? ANON_PAGE : 0), 0};
    if (p->slot || p->data) {
      if (!p->data && (!(p->perm & R) && !protect_pages(p->va, PAGE, R)))
        return false;
      if (!p->data && !fault(p))
        return false;
      static const u8 zero[4096];
      if (memcmp(p->data, zero, PAGE))
        rec.bytes = PAGE;
    }
    if (!io_all(f, &rec, sizeof rec, true) ||
        (rec.bytes && !io_all(f, p->data, PAGE, true)))
      return false;
  }
  return true;
}
static char buffer[65536];
static char restored_name[4096];
bool checkpoint_app(CPU *cpu, const char *path) {
  bool save = !path;
  AppHeader h = {.abi = sizeof(AppHeader)};
  memcpy(h.magic, "KILNAP02", 8);
  if (save) {
    if (!checkpoint_thread(&h.tid, true) ||
        !checkpoint_signals(h.signals, true))
      return false;
    struct rlimit lim;
    if (getrlimit(RLIMIT_NOFILE, &lim) || lim.rlim_cur > 1048576)
      return false;
    for (int i = 3; i < (int)lim.rlim_cur; i++)
      if (fcntl(i, F_GETFD) >= 0 || errno != EBADF)
        return false;
    h.initial = initial_brk;
    h.brk = program_brk;
    h.hint = checkpoint_hint;
    h.cpu = *cpu;
    h.cpu.m = NULL;
    h.cpu.excl_valid = false;
    h.reservations = reservation_count;
    h.size = sizeof(h) + reservation_count * sizeof(Reservation);
    if (strlen(executable) >= sizeof h.program)
      return false;
    strcpy(h.program, executable);
  }
  FILE *f = save ? fdopen(dup(1), "wb") : fopen(path, "rb");
  if (!f)
    return false;
  setvbuf(f, buffer, _IOFBF, sizeof buffer);
  if (!io_all(f, &h, sizeof h, save) || memcmp(h.magic, "KILNAP02", 8) ||
      h.abi != sizeof h || h.reservations > MAX_RESERVATIONS ||
      h.size != sizeof(h) + h.reservations * sizeof(Reservation) ||
      !memchr(h.program, 0, sizeof h.program))
    return false;
  if (!io_all(f, reservations, h.reservations * sizeof(Reservation), save))
    return false;
  Record end = {0};
  if (save)
    return save_table(f, &root, 3) && io_all(f, &end, sizeof end, true) &&
           !fclose(f);
  reservation_count = h.reservations;
  for (unsigned i = 0; i < reservation_count; i++)
    if (reservations[i].hi <= reservations[i].lo || reservations[i].hi > TOP ||
        (i && reservations[i].lo < reservations[i - 1].hi))
      return false;
  // The publisher puts all descriptors ahead of page-aligned payloads.
  // Bind immutable EROFS ranges privately. Linux faults only pages touched
  // after restore and handles copy-on-write for each fresh process.
  struct stat st;
  if (!h.ranges || h.ranges > MAX_VIRTUAL || fstat(fileno(f), &st) ||
      !S_ISREG(st.st_mode))
    return false;
  u64 offset = UP(h.size + h.ranges * sizeof(Record));
  u64 last = 0;
  for (unsigned i = 0; i < h.ranges; i++) {
    Record r;
    if (!io_all(f, &r, sizeof r, false) || r.addr < last || !r.bytes ||
        r.bytes % PAGE || !range(r.addr, r.bytes) ||
        (r.prot & ~(7 | ANON_PAGE | 32)))
      return false;
    last = r.addr + r.bytes;
    if (r.prot & 32) {
      if (!map_pages(r.addr, r.bytes, r.prot & ~32))
        return false;
    } else {
      if (offset + r.bytes > (u64)st.st_size ||
          !private_file_pages(r.addr, r.bytes, r.prot, fileno(f), offset))
        return false;
      offset += r.bytes;
    }
  }
  if (offset != (u64)st.st_size)
    return false;
  fclose(f);
  if (h.cpu.el || h.cpu.sp_sel || h.cpu.m || h.cpu.x[8] != 63 || h.cpu.x[0] ||
      !code_version(h.cpu.pc))
    return false;
  initial_brk = h.initial;
  program_brk = h.brk;
  checkpoint_hint = h.hint;
  strcpy(restored_name, h.program);
  executable = restored_name;
  *cpu = h.cpu;
  return checkpoint_thread(&h.tid, false) &&
         checkpoint_signals(h.signals, false);
}
