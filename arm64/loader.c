// ELF64 Linux process entry in a 48-bit, little-endian AArch64 address space.
#include "pages.h"
#include <elf.h>
#include <sys/auxv.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <unistd.h>

extern char **environ;
extern s64 dispatch(CPU *);
extern void jit_start(void),jit_report(void),deliver_signals(CPU *);
extern void execution_lock(void),execution_unlock(void);
#include <sys/syscall.h>
int run_guest(CPU *cpu);
u64 initial_brk, program_brk;
bool trace;
const char *executable;
static const u64 stack_top = 0x7fffffff0000ULL;
static const u64 stack_size = 8 << 20;
static u64 sp;
static bool capture_app;
extern bool checkpoint_app(CPU *,const char *);

static void fail(const char *reason) {
  fprintf(stderr, "a64: %s: %s\n", executable, reason);
  exit(126);
}
static u64 push(const void *data, size_t len) {
  if (len > sp - (stack_top - stack_size))
    fail("argument list too large");
  sp -= len;
  if (!copyout(sp, data, len))
    fail("stack allocation failed");
  return sp;
}

static void exact(int fd, void *buf, size_t n, off_t off) {
  if (pread(fd, buf, n, off) != (ssize_t)n)
    fail("truncated ELF");
}

static u64 load_elf(const char *path, u64 bias, u64 *phdr, int *count, char *interp) {
  errno=0;
  int fd=phdr?(int)getauxval(AT_EXECFD):-1;
  if(fd<0||errno)fd=open(path,O_RDONLY|O_CLOEXEC);
  if (fd < 0)
    fail(path);
  struct stat st;
  Elf64_Ehdr hdr;
  if (fstat(fd, &st) || !S_ISREG(st.st_mode) || !(st.st_mode & 0111))
    fail("not executable");
  exact(fd, &hdr, sizeof hdr, 0);
  if (memcmp(hdr.e_ident, "\177ELF\2\1\1", 7) || hdr.e_machine != EM_AARCH64 ||
      (hdr.e_type != ET_EXEC && hdr.e_type != ET_DYN) || hdr.e_phnum > 256 ||
      hdr.e_phentsize != sizeof(Elf64_Phdr) || hdr.e_phoff > (u64)st.st_size)
    fail("expected a little-endian AArch64 ELF");
  if (hdr.e_type == ET_EXEC)
    bias = 0;
  if (hdr.e_entry >= TOP - bias)
    fail("invalid entry");
  if (count)
    *count = hdr.e_phnum;
  for (unsigned i = 0; i < hdr.e_phnum; i++) {
    Elf64_Phdr p;
    exact(fd, &p, sizeof p, hdr.e_phoff + sizeof(p) * i);
    if (p.p_type == PT_INTERP) {
      if (!interp || p.p_filesz < 2 || p.p_filesz > 4096 || p.p_offset > (u64)st.st_size)
        fail("bad interpreter");
      exact(fd, interp, p.p_filesz, p.p_offset);
      if (interp[0] != '/' || interp[p.p_filesz - 1])
        fail("bad interpreter path");
      continue;
    }
    if (p.p_type != PT_LOAD || !p.p_memsz)
      continue;
    if (p.p_vaddr >= TOP - bias || p.p_memsz > TOP - bias - p.p_vaddr || p.p_filesz > p.p_memsz ||
        p.p_offset > (u64)st.st_size || p.p_filesz > (u64)st.st_size - p.p_offset)
      fail("invalid segment");
    u64 addr = bias + p.p_vaddr, lo = DOWN(addr), hi = UP(addr + p.p_memsz);
    if (!map_pages(lo, hi - lo, R | W))
      fail("segment allocation");
    if (phdr && hdr.e_phoff >= p.p_offset && hdr.e_phoff - p.p_offset < p.p_filesz)
      *phdr = addr + (hdr.e_phoff - p.p_offset);
    for (u64 off = 0; off < p.p_filesz;) {
      u8 b[32768];
      size_t n = p.p_filesz - off > sizeof b ? sizeof b : p.p_filesz - off;
      exact(fd, b, n, p.p_offset + off);
      if (!copyout(addr + off, b, n))
        fail("segment copy");
      off += n;
    }
    unsigned perm =
        (p.p_flags & PF_R ? R : 0) | (p.p_flags & PF_W ? W : 0) | (p.p_flags & PF_X ? X : 0);
    if (!protect_pages(lo, hi - lo, perm))
      fail("segment protection");
    if (phdr && hi > initial_brk)
      initial_brk = hi;
  }
  close(fd);
  return bias + hdr.e_entry;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: a64 PROGRAM [ARG...]\n");
    return 2;
  }
  trace = getenv("KILN_A64_TRACE") != NULL;
  executable = argv[1];
  if (!start_paging())
    fail("Linux MMU backing unavailable");
  if(argc==3&&!strcmp(argv[1],"--kiln-resume")){
    CPU cpu={0};
    if(!checkpoint_app(&cpu,argv[2]))fail("cannot restore application");
    jit_start();
    cpu.x[0]=dispatch(&cpu);
    return run_guest(&cpu);
  }
  if(argc>=3&&!strcmp(argv[1],"--kiln-save")){
    capture_app=true;
    argc--;argv++;executable=argv[1];
  }
  u64 phdr = 0, base = 0;
  int phnum = 0;
  char interp[4096] = {0};
  u64 entry = load_elf(executable, 0x40000000, &phdr, &phnum, interp), pc = entry;
  if (interp[0]) {
    base = 0x7000000000ULL;
    pc = load_elf(interp, base, NULL, NULL, NULL);
  }
  program_brk = initial_brk;
  if (!map_pages(stack_top - stack_size, stack_size, R | W))
    fail("stack mapping");
  sp = stack_top;
  int envc = 0;
  while (environ[envc])
    envc++;
  u64 *words = calloc(argc + envc + 64, sizeof(u64));
  if (!words)
    fail("startup allocation");
  int i = 0;
  // binfmt_misc P passes the original argv[0] after the executable path.
  int first = !strcmp(argv[0], "/run/kiln-elf") && argc > 2 ? 2 : 1;
  u64 execfn = push(executable, strlen(executable) + 1);
  // Linux packs argv and environ strings contiguously, with increasing
  // addresses. Programs that update the process title rely on this order.
  words[i++] = argc - first;
  int args_at = i, env_at = args_at + argc - first + 1;
  for (int j = envc - 1; j >= 0; --j)
    words[env_at + j] = push(environ[j], strlen(environ[j]) + 1);
  for (int j = argc - 1; j >= first; --j)
    words[args_at + j - first] = push(argv[j], strlen(argv[j]) + 1);
  // calloc left the two vector terminators zeroed.
  i = env_at + envc + 1;
  unsigned char seed[16];
  if (getrandom(seed, sizeof seed, 0) != sizeof seed)
    fail("getrandom");
  // HWCAP from the supported EL0 instruction classes.
  const unsigned hwcap = 3u | (0x3fu<<3) | (1u<<13) | (1u<<15) | (1u<<17) |
                          (1u<<20) | (1u<<21) | (1u<<26);
  u64 aux[] = {AT_PHDR,   phdr,      AT_PHENT,  sizeof(Elf64_Phdr),
               AT_PHNUM,  phnum,     AT_PAGESZ, PAGE,
               AT_BASE,   base,      AT_ENTRY,  entry,
               AT_CLKTCK, 100,       AT_UID,    getuid(),
               AT_EUID,   geteuid(), AT_GID,    getgid(),
               AT_EGID,   getegid(), AT_HWCAP, hwcap,
               AT_SECURE, 0,         AT_RANDOM, push(seed, sizeof seed),
               AT_EXECFN, execfn,    AT_NULL,   0};
  memcpy(words + i, aux, sizeof aux);
  size_t n = i * 8 + sizeof aux;
  sp -= (sp - n) & 15;
  push(words, n);
  free(words);
  if (!flush_pages())
    fail("Linux MMU writeback failed");
  CPU cpu = {0};
  arm64_reset(&cpu, pc, sp);
  jit_start();
  return run_guest(&cpu);
}

int run_guest(CPU *cpu) {
  for (;;) {
    execution_lock();
    int ec = arm64_run(cpu, 16384);
    execution_unlock();
    if (ec == ARM64_BUDGET) {
      syscall(SYS_gettid);
      deliver_signals(cpu);
      continue;
    }
    if (ec != EC_SVC64) {
      extern bool signal_fault(CPU *,int,int,u64);
      if(signal_fault(cpu,(ec==EC_IABORT_LOWER||ec==EC_DABORT_LOWER)?11:4,1,cpu->far[1]))continue;
      fprintf(stderr, "a64: fault ec=%d pc=%llx address=%llx\n", ec, cpu->pc, cpu->far[1]);
      return ec == EC_DABORT_LOWER || ec == EC_IABORT_LOWER ? 139 : 132;
    }
    if (trace)
      fprintf(stderr, "svc %llu(%llx,%llx,%llx)\n", cpu->x[8], cpu->x[0], cpu->x[1], cpu->x[2]);
    if(capture_app&&cpu->x[8]==63&&!cpu->x[0]){
      execution_lock();
      if(!checkpoint_app(cpu,NULL))fail("application has unsupported state");
      _exit(0);
    }
    cpu->x[0] = dispatch(cpu);
    if (trace)
      fprintf(stderr, "= %lld\n", (s64)cpu->x[0]);
  }
}
