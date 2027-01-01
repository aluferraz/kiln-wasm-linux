// Each Linux CLONE_THREAD task runs in a Wasm worker with a private emulator
// register file. A short execution lock keeps the software translation cache
// coherent. Blocking I/O and waits run outside it.
#define _GNU_SOURCE
#include "pages.h"
#include <pthread.h>
#include <errno.h>
#include <stdlib.h>
#include <limits.h>
#include <sched.h>
#include <stdatomic.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <time.h>

extern int run_guest(CPU *);
extern void jit_start(void),jit_report(void);
// Each live worker can have only one outstanding ticket. A dedicated
// futex per slot lets the owner wake just its successor, even if other
// workers are sleeping. MAX_THREADS divides the unsigned wrap interval.
enum { MAX_THREADS = 128, FUTEX_WAIT_PRIVATE = 128, FUTEX_WAKE_PRIVATE = 129 };
static _Atomic unsigned issued, turn[MAX_THREADS];
static _Thread_local unsigned ticket;
static _Thread_local int depth;
static _Thread_local u64 clear_tid;
static unsigned live=1;
void execution_lock(void){
  if(depth++)return;
  ticket=atomic_fetch_add(&issued,1);
  _Atomic unsigned *slot=&turn[ticket%MAX_THREADS];
  unsigned seen=atomic_load(slot);
  if(seen==ticket)return;
  int saved=errno;
  do {
    syscall(SYS_futex,slot,FUTEX_WAIT_PRIVATE,seen,NULL,NULL,0);
  } while((seen=atomic_load(slot))!=ticket);
  errno=saved;
}
void execution_unlock(void){
  if(--depth)return;
  unsigned next=ticket+1;
  _Atomic unsigned *slot=&turn[next%MAX_THREADS];
  // Sequential consistency pairs with fetch_add then load above. Either
  // the waiter sees its turn or we see its ticket and issue the wake.
  atomic_store(slot,next);
  if(atomic_load(&issued)!=next){
    int saved=errno;
    syscall(SYS_futex,slot,FUTEX_WAKE_PRIVATE,1,NULL,NULL,0);
    errno=saved;
  }
}

struct waiter {
  u64 key;
  u32 mask;
  int ready;
  struct waiter *next;
};
static struct waiter *queue;
void threads_after_fork(u64 child_tid){
  // No parent ticket holders or guest futex waiters exist in this mm.
  queue=NULL;
  live=1;
  clear_tid=child_tid;
  depth=0;
  ticket=0;
  atomic_store(&issued,0);
  for(unsigned i=0;i<MAX_THREADS;i++)atomic_store(&turn[i],0);
}
static int wake(u64 key,unsigned limit,u32 mask){
  unsigned n=0;
  for(struct waiter *w=queue;w&&n<limit;w=w->next){
    if(w->key==key&&(w->mask&mask)&&!w->ready){
      __atomic_store_n(&w->ready,1,__ATOMIC_RELEASE);
      syscall(SYS_futex,&w->ready,129,1,0,0,0);
      n++;
    }
  }
  return n;
}
static int futex_guest(u64 *x){
  unsigned cmd=x[1]&127;
  u32 mask=cmd==9||cmd==10?(u32)x[5]:UINT_MAX;
  if(!mask||x[0]%4)return -EINVAL;
  if (cmd == 5) {
    // FUTEX_WAKE_OP compares the pre-update signed word. Keep the update
    // and both wake decisions indivisible to translated threads.
    if (x[4]%4 || (int)x[2]<0 || (int)x[3]<0) return -EINVAL;
    u32 code=x[5], op=(code>>28)&7, cmp=(code>>24)&15;
    if(op>4 || cmp>5) return -ENOSYS;
    u32 arg=(int)(code<<8)>>20;
    if(code>>31) arg=1u<<(arg&31);
    int ref=(int)(code<<20)>>20;
    execution_lock();
    u32 old;
    if(!copyin(&old,x[4],4)){execution_unlock();return -EFAULT;}
    u32 value=op==0?arg:op==1?old+arg:op==2?old|arg:op==3?old&~arg:old^arg;
    if(!copyout(x[4],&value,4)){execution_unlock();return -EFAULT;}
    int v=(int)old;
    bool second=cmp==0?v==ref:cmp==1?v!=ref:cmp==2?v<ref:
                cmp==3?v<=ref:cmp==4?v>ref:v>=ref;
    int n=wake(x[0],x[2],UINT_MAX);
    if(second)n+=wake(x[4],x[3],UINT_MAX);
    execution_unlock();
    return n;
  }
  if (cmd == 3 || cmd == 4) {
    // musl's condition variable broadcast transfers waiters from the
    // barrier to the associated mutex. Their Wasm wait address is local
    // to each waiter, so only the guest lookup key needs to move.
    if (x[4] % 4 || (int)x[2] < 0 || (int)x[3] < 0)
      return -EINVAL;
    execution_lock();
    u32 value;
    if (cmd == 4) {
      bool valid = copyin(&value, x[0], sizeof value);
      if (!valid || value != (u32)x[5]) {
        execution_unlock();
        return valid ? -EAGAIN : -EFAULT;
      }
    }
    int count = wake(x[0], x[2], UINT_MAX);
    unsigned remaining = x[3];
    for (struct waiter *w = queue; w && remaining; w = w->next) {
      if (w->key == x[0] && !w->ready) {
        w->key = x[4];
        remaining--;
        count++;
      }
    }
    execution_unlock();
    return count;
  }
  if(cmd!=0&&cmd!=1&&cmd!=9&&cmd!=10)return -ENOSYS;
  execution_lock();
  if(cmd==1||cmd==10){
    int n=wake(x[0],x[2],mask);
    execution_unlock();
    return n;
  }
  u32 current;
  int rc=0;
  s64 ts[2];
  if(!copyin(&current,x[0],4))rc=-EFAULT;
  else if(current!=(u32)x[2])rc=-EAGAIN;
  else if(x[3]&&!copyin(ts,x[3],sizeof ts))rc=-EFAULT;
  if(rc){execution_unlock();return rc;}
  struct waiter item={x[0],mask,0,queue};
  queue=&item;
  execution_unlock();
  int op=cmd|128|(x[1]&256);
  if(syscall(SYS_futex_time64,&item.ready,op,0,x[3]?ts:NULL,NULL,mask)<0)rc=-errno;
  execution_lock();
  struct waiter **link=&queue;
  while(*link && *link!=&item)link=&(*link)->next;
  if(*link)*link=item.next;
  if(item.ready)rc=0;
  execution_unlock();
  return rc;
}
struct launch {
  CPU regs;
  int tid;
  pthread_mutex_t mutex;
  pthread_cond_t started;
};
static void *start(void *arg){
  struct launch *p=arg;
  CPU regs=p->regs;
  int tid=syscall(SYS_gettid);
  unsigned flags=regs.x[0];
  clear_tid=flags&CLONE_CHILD_CLEARTID?regs.x[4]:0;
  if(flags&CLONE_SETTLS)regs.tpidr[0]=regs.x[3];
  if(flags&CLONE_CHILD_SETTID)copyout(regs.x[4],&tid,4);
  if(flags&CLONE_PARENT_SETTID)copyout(regs.x[2],&tid,4);
  regs.sp_el[0]=regs.x[1];
  regs.x[0]=0;
  regs.excl_valid=false;
  pthread_mutex_lock(&p->mutex);
  p->tid=tid;
  pthread_cond_signal(&p->started);
  pthread_mutex_unlock(&p->mutex);
  jit_start();
  int code=run_guest(&regs);
  _exit(code);
}
static int create(CPU *cpu){
  unsigned flags=cpu->x[0];
  if(!(flags&CLONE_THREAD)||!(flags&CLONE_SIGHAND)||!cpu->x[1])return -ENOTSUP;
  execution_lock();
  if(live>=MAX_THREADS){execution_unlock();return -EAGAIN;}
  if(((flags&CLONE_PARENT_SETTID)&&!mem_host_ptr(cpu,cpu->x[2],4,ACC_WRITE))||
     ((flags&CLONE_CHILD_SETTID)&&!mem_host_ptr(cpu,cpu->x[4],4,ACC_WRITE))){
    execution_unlock();return -EFAULT;
  }
  live++;
  execution_unlock();
  struct launch p={*cpu,0,PTHREAD_MUTEX_INITIALIZER,PTHREAD_COND_INITIALIZER};
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr,1024*1024);
  pthread_attr_setdetachstate(&attr,PTHREAD_CREATE_DETACHED);
  pthread_t t;
  pthread_mutex_lock(&p.mutex);
  int rc=pthread_create(&t,&attr,start,&p);
  pthread_attr_destroy(&attr);
  if(!rc)while(!p.tid)pthread_cond_wait(&p.started,&p.mutex);
  pthread_mutex_unlock(&p.mutex);
  pthread_cond_destroy(&p.started);
  pthread_mutex_destroy(&p.mutex);
  if(rc){execution_lock();live--;execution_unlock();return -rc;}
  return p.tid;
}
s64 thread_call(CPU *cpu){
  u64 *x=cpu->x;
  switch(x[8]){
    case 96: clear_tid=x[0]; return syscall(SYS_gettid);
    case 178:return syscall(SYS_gettid);
    case 98:return futex_guest(x);
    case 220:return create(cpu);
    case 93:
      execution_lock();
      if(clear_tid){
        u32 zero=0;
        if(copyout(clear_tid,&zero,4))wake(clear_tid,1,UINT_MAX);
      }
      unsigned left=--live;
      execution_unlock();
      if(left){jit_report();pthread_exit(NULL);}
      // fall through
    case 94:jit_report();_exit(x[0]&255);
    default:return -ENOSYS;
  }
}

bool checkpoint_thread(u64 *tid,bool save){
  if(live!=1)return false;
  if(save){*tid=clear_tid;return true;}
  clear_tid=*tid;
  int self=syscall(SYS_gettid);
  return !clear_tid||copyout(clear_tid,&self,sizeof self);
}
