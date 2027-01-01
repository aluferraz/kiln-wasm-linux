// Linux wasm invokes a function-table callback on syscall exit. Record the
// notification there and construct a real AArch64 frame only after the
// translator has returned from the syscall and finished copying its buffers.
#define _GNU_SOURCE
#include "pages.h"
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

extern void execution_lock(void), execution_unlock(void);

typedef struct {
  u64 handler, flags, restorer, mask;
} Action;
typedef struct {
  u64 base;
  int flags, pad;
  u64 size;
} AltStack;
typedef struct {
  int number, error, code, pad;
  int pid, uid, status, reserved;
  s64 user, system;
  u8 rest[80];
} ArmInfo;
typedef struct {
  ArmInfo info;
  u64 flags, link;
  AltStack stack;
  u64 mask[16], pad;
  u64 fault, regs[31], sp, pc, pstate, reserved;
  u32 magic, size, fpsr, fpcr;
  V128 vectors[32];
  u8 extra[4096 - 528];
} Frame;
_Static_assert(sizeof(ArmInfo) == 128 && offsetof(Frame, fault) == 304 &&
                   offsetof(Frame, magic) == 592 && sizeof(Frame) == 4688,
               "arm64 rt_sigframe");

static pthread_mutex_t action_lock = PTHREAD_MUTEX_INITIALIZER;
static Action actions[65];
static u64 trampoline;
static _Thread_local AltStack alt = {.flags = SS_DISABLE};
static _Thread_local volatile u64 pending;
static _Thread_local ArmInfo details[65];

void signals_before_fork(void) { pthread_mutex_lock(&action_lock); }
void signals_after_fork(bool child) {
  if (child) {
    pending = 0;
    action_lock = (pthread_mutex_t)PTHREAD_MUTEX_INITIALIZER;
  } else
    pthread_mutex_unlock(&action_lock);
}

static ArmInfo translate_info(int sig, const siginfo_t *info) {
  ArmInfo out = {.number = sig,
                 .error = info->si_errno,
                 .code = info->si_code,
                 .pid = info->si_pid,
                 .uid = info->si_uid};
  if (sig == SIGCHLD) {
    out.status = info->si_status;
    out.user = info->si_utime;
    out.system = info->si_stime;
  } else if (info->si_code == SI_QUEUE)
    out.status = info->si_value.sival_int;
  return out;
}
static void notify(int sig, siginfo_t *info, void *context) {
  if (sig < 1 || sig > 64)
    return;
  details[sig] = translate_info(sig, info);
  pending |= 1ull << (sig - 1);
}

// Guest libc owns its NPTL signals. The public musl wrappers reject
// 32..34 and strip their bits from returned masks. The translator uses
// neither pthread_cancel, POSIX thread timers nor musl's credential
// broadcast (guest credential changes use per-thread raw syscalls).
extern int __libc_sigaction(int, const struct sigaction *, struct sigaction *);
static int guest_mask(int how, const sigset_t *set, sigset_t *old) {
  return syscall(SYS_rt_sigprocmask, how, set, old, 8);
}

static int action(int sig, u64 next, u64 previous) {
  if (sig < 1 || sig > 64)
    return -EINVAL;
  Action change, old;
  struct sigaction sa = {0}, prior = {0};
  if (next) {
    if (!copyin(&change, next, sizeof change))
      return -EFAULT;
    sa.sa_flags = change.flags & ~SA_RESTORER;
    memcpy(&sa.sa_mask, &change.mask, 8);
    if (change.handler > 1) {
      sa.sa_sigaction = notify;
      sa.sa_flags |= SA_SIGINFO;
    } else
      sa.sa_handler = change.handler ? SIG_IGN : SIG_DFL;
  }
  pthread_mutex_lock(&action_lock);
  int rc = 0;
  if (next && change.handler > 1 && !(change.flags & SA_RESTORER) && !trampoline) {
    // mov x8,#139; svc #0. Musl supplies its own restorer, glibc may
    // rely on the kernel-provided vDSO return stub.
    const u32 stub[] = {0xd2801168, 0xd4000001};
    execution_lock();
    u64 addr = find_gap(0x7fff00000000ull, PAGE);
    if (!addr || !map_pages(addr, PAGE, R | W) || !copyout(addr, stub, sizeof stub) ||
        !protect_pages(addr, PAGE, R | X))
      rc = -ENOMEM;
    else
      trampoline = addr;
    execution_unlock();
  }
  if (!rc) {
    int result;
    if (sig >= 32 && sig <= 34) {
      // The notification only queues a guest handler. Restarting a
      // blocked host wait before delivery can deadlock setxid's sender.
      sa.sa_flags &= ~SA_RESTART;
      result = __libc_sigaction(sig, next ? &sa : NULL, &prior);
    } else
      result = sigaction(sig, next ? &sa : NULL, &prior);
    if (result) rc = -errno;
  }
  if (!rc) {
    old = actions[sig];
    if (prior.sa_handler == SIG_DFL || prior.sa_handler == SIG_IGN)
      old.handler = prior.sa_handler == SIG_IGN;
    if (next)
      actions[sig] = change;
  }
  pthread_mutex_unlock(&action_lock);
  if (rc)
    return rc;
  return previous && !copyout(previous, &old, sizeof old) ? -EFAULT : 0;
}
static bool on_alt(u64 sp) { return !(alt.flags & SS_DISABLE) && sp - alt.base < alt.size; }
static s64 restore(CPU *cpu) {
  Frame f;
  u64 addr = cpu->sp_el[0];
  if (addr % 16 || !copyin(&f, addr, sizeof f) || f.magic != 0x46508001 || f.size != 528)
    return -EFAULT;
  sigset_t mask = {0};
  memcpy(&mask, f.mask, 8);
  if (guest_mask(SIG_SETMASK, &mask, NULL))
    return -errno;
  memcpy(cpu->x, f.regs, sizeof f.regs);
  memcpy(cpu->v, f.vectors, sizeof f.vectors);
  cpu->pc = f.pc;
  cpu->sp_el[0] = f.sp;
  cpu->nzcv = f.pstate & 0xf0000000;
  cpu->fpsr = f.fpsr;
  cpu->fpcr = f.fpcr;
  cpu->excl_valid = false;
  alt = f.stack;
  alt.flags &= SS_DISABLE;
  return cpu->x[0];
}
static bool enter_handler(CPU *cpu, int sig, ArmInfo info, u64 fault, u64 blocked) {
  u64 bit = 1ull << (sig - 1);
  pthread_mutex_lock(&action_lock);
  Action act = actions[sig];
  if (act.flags & SA_RESETHAND)
    actions[sig] = (Action){0};
  pthread_mutex_unlock(&action_lock);
  if (act.handler <= 1)
    return false;
  Frame f = {.info = info,
             .fault = fault,
             .stack = alt,
             .sp = cpu->sp_el[0],
             .pc = cpu->pc,
             .pstate = cpu->nzcv,
             .magic = 0x46508001,
             .size = 528,
             .fpcr = cpu->fpcr,
             .fpsr = cpu->fpsr};
  f.mask[0] = blocked;
  memcpy(f.regs, cpu->x, sizeof f.regs);
  memcpy(f.vectors, cpu->v, sizeof f.vectors);
  u64 sp = f.sp;
  if ((act.flags & SA_ONSTACK) && !(alt.flags & SS_DISABLE) && !on_alt(sp))
    sp = alt.base + alt.size;
  sp = (sp - sizeof f) & ~15ull;
  if (!copyout(sp, &f, sizeof f))
    _exit(128 + SIGSEGV);
  u64 mask = act.mask | ((act.flags & SA_NODEFER) ? 0 : bit);
  sigset_t set = {0};
  memcpy(&set, &mask, 8);
  guest_mask(SIG_BLOCK, &set, NULL);
  cpu->sp_el[0] = sp;
  cpu->x[0] = sig;
  cpu->x[1] = sp;
  cpu->x[2] = sp + sizeof(ArmInfo);
  cpu->x[30] = act.flags & SA_RESTORER ? act.restorer : trampoline;
  cpu->pc = act.handler;
  cpu->excl_valid = false;
  return true;
}

bool signal_fault(CPU *cpu, int sig, int code, u64 addr) {
  sigset_t old = {0};
  if (sig < 1 || sig > 64 || guest_mask(SIG_SETMASK, NULL, &old))
    return false;
  u64 blocked;
  memcpy(&blocked, &old, 8);
  if (blocked & (1ull << (sig - 1)))
    return false;
  ArmInfo info = {.number = sig, .code = code};
  memcpy(&info.pid, &addr, sizeof addr);
  return enter_handler(cpu, sig, info, addr, blocked);
}

void deliver_signals(CPU *cpu) {
  if (!pending)
    return;
  sigset_t old = {0};
  if (guest_mask(SIG_SETMASK, NULL, &old))
    return;
  u64 blocked;
  memcpy(&blocked, &old, 8);
  u64 ready = pending & ~blocked;
  if (!ready)
    return;
  int sig = __builtin_ctzll(ready) + 1;
  u64 bit = 1ull << (sig - 1);
  pending &= ~bit;
  enter_handler(cpu, sig, details[sig], 0, blocked);
}

s64 signal_call(CPU *cpu) {
  u64 a = cpu->x[0], b = cpu->x[1], c = cpu->x[2], d = cpu->x[3];
  sigset_t set = {0}, old = {0};
  switch (cpu->x[8]) {
  case 130:
    return syscall(SYS_tkill, (int)a, (int)b) < 0 ? -errno : 0;
  case 131:
    return syscall(SYS_tgkill, (int)a, (int)b, (int)c) < 0 ? -errno : 0;
  case 132: {
    AltStack prev = alt;
    if (on_alt(cpu->sp_el[0]))
      prev.flags = SS_ONSTACK;
    if (a) {
      AltStack next;
      if (prev.flags == SS_ONSTACK)
        return -EPERM;
      if (!copyin(&next, a, sizeof next))
        return -EFAULT;
      if (next.flags != 0 && next.flags != SS_DISABLE)
        return -EINVAL;
      if (!next.flags && next.size < 5120)
        return -ENOMEM;
      alt = next.flags ? (AltStack){.flags = SS_DISABLE} : next;
    }
    return b && !copyout(b, &prev, sizeof prev) ? -EFAULT : 0;
  }
  case 133:
    if (b != 8)
      return -EINVAL;
    if (!copyin(&set, a, 8))
      return -EFAULT;
    return sigsuspend(&set) < 0 ? -errno : 0;
  case 134:
    return d == 8 ? action(a, b, c) : -EINVAL;
  case 135:
    if (d != 8)
      return -EINVAL;
    if (b && !copyin(&set, b, 8))
      return -EFAULT;
    if (guest_mask(a, b ? &set : NULL, &old) < 0)
      return -errno;
    return c && !copyout(c, &old, 8) ? -EFAULT : 0;
  case 136:
    if (b != 8)
      return -EINVAL;
    if (sigpending(&set))
      return -errno;
    return copyout(a, &set, 8) ? 0 : -EFAULT;
  case 137: {
    if (d != 8)
      return -EINVAL;
    s64 ts[2];
    if (!copyin(&set, a, 8) || (c && !copyin(ts, c, sizeof ts)))
      return -EFAULT;
    siginfo_t info = {0};
    int sig = syscall(SYS_rt_sigtimedwait_time64, &set, &info, c ? ts : NULL, 8);
    if (sig < 0)
      return -errno;
    ArmInfo out = translate_info(sig, &info);
    return b && !copyout(b, &out, sizeof out) ? -EFAULT : sig;
  }
  case 139:
    return restore(cpu);
  default:
    return -ENOSYS;
  }
}

bool checkpoint_signals(void *data,bool save){
  typedef struct {Action list[65];AltStack stack;u64 stub,mask;} Saved;
  _Static_assert(sizeof(Saved)<=280*8,"signal checkpoint");
  Saved *s=data;
  if(save){
    if(pending)return false;
    memcpy(s->list,actions,sizeof actions);
    s->stub=trampoline;s->stack=alt;
    return !syscall(SYS_rt_sigprocmask,SIG_SETMASK,NULL,&s->mask,8);
  }
  trampoline=s->stub;alt=s->stack;
  for(int i=1;i<=64;i++){
    Action a=s->list[i];
    if(!a.handler&&!a.flags&&!a.mask)continue;
    struct sigaction sa={0};
    sa.sa_flags=a.flags&~SA_RESTORER;
    memcpy(&sa.sa_mask,&a.mask,8);
    if(a.handler>1){sa.sa_sigaction=notify;sa.sa_flags|=SA_SIGINFO;}
    else sa.sa_handler=a.handler?SIG_IGN:SIG_DFL;
    if(i>=32&&i<=34)sa.sa_flags&=~SA_RESTART;
    if(__libc_sigaction(i,&sa,NULL))return false;
    actions[i]=a;
  }
  return !syscall(SYS_rt_sigprocmask,SIG_SETMASK,&s->mask,NULL,8);
}
