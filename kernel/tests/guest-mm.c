// Freestanding Wasm userspace probe. Uses the kernel's actual imported ABI.
__attribute__((import_module("linux"), import_name("syscall")))
extern int linux_syscall(int,int,int,int,int,int,int);
#define sc(n,a,b,c) linux_syscall(n,(int)(a),(int)(b),(int)(c),0,0,0)
#define mm(op,ptr,off,n) linux_syscall(253,op,(int)(ptr),off,n,0,0)
#define msg(s) sc(64,1,s,sizeof(s)-1)
#define STR_(x) #x
#define STR(x) STR_(x)
#define check(c) do { if(!(c)){msg("FAILED at line " STR(__LINE__) ": " #c "\n"); sc(93,1,0,0); __builtin_trap();} }while(0)
static unsigned char data[4096], checkdata[4096];
static char maps[4096];
static const unsigned last=0x40000000-4096;
static void child(int arg) {
  check(arg==42);
  check(mm(1,checkdata,0,4096)==0);
  for(int i=0;i<4096;i++)check(checkdata[i]==data[i]);
  data[0]=123;
  check(mm(2,data,0,4096)==0);
  check(mm(1,checkdata,0,4096)==0);
  check(checkdata[0]==123);
  sc(93,0,0,0);
  __builtin_trap();
}

// A plain Wasm module must still be denied private COPY while another
// worker shares its linear memory. Keep the worker alive until checked.
static int release;
static void sibling(int arg) {
  while (!__atomic_load_n(&release, __ATOMIC_ACQUIRE))
    sc(124,0,0,0);
  sc(93,0,0,0);
  __builtin_trap();
}
void _start(void){
  msg("guest-mm-test start\n");
  check(mm(1,data,0,1)==-14);
  check(mm(0,0,0,0)==0);
  check(mm(0,0,0,0)==-17);
  int fd=sc(56,-100,"/proc/self/maps",0);
  check(fd>=0);
  int bytes=sc(63,fd,maps,sizeof(maps));
  check(bytes>0);
  sc(64,1,maps,bytes);
  check(mm(1,data,last,4096)==0);
  for(int i=0;i<4096;i++){check(data[i]==0); data[i]=(i%251)+1;}
  check(mm(2,data,last,4096)==0);
  check(mm(1,checkdata,last,4096)==0);
  for(int i=0;i<4096;i++)check(checkdata[i]==data[i]);
  check(mm(2,data,0,4096)==0);
  check(mm(2,data,4096+17,4096)==0);
  check(mm(1,checkdata,4096+17,4096)==0);
  for(int i=0;i<4096;i++)check(checkdata[i]==data[i]);
  check(mm(3,0,last,4096)==0);
  check(mm(1,checkdata,last,4096)==0);
  for(int i=0;i<4096;i++)check(checkdata[i]==0);
  check(mm(1,checkdata,0,4096)==0);
  for(int i=0;i<4096;i++)check(checkdata[i]==data[i]);
  check(mm(1,data,last+1,4096)==-22);
  check(mm(2,data,-2,2)==-22);
  check(mm(1,data,0,4097)==-22);
  check(mm(1,data,0,0)==-22);
  check(mm(3,0,1,4096)==-22);
  check(mm(3,0,0,4095)==-22);
  check(mm(4,data,0,4096)==-22);
  check(mm(1,-1,0,4096)==-14);
  check(mm(2,0,0,4096)==-14);
  check(mm(1,0x10000000,0,4096)==-14);
  // arch/wasm clone takes a table index, callback argument, then flags.
  static int status;
  int shared=sc(220,sibling,0,0x100|17);
  check(shared>0);
  int blocked=sc(220,child,42,17);
  __atomic_store_n(&release,1,__ATOMIC_RELEASE);
  check(blocked==-95);
  check(sc(260,shared,&status,0)==shared);
  check(status==0);
  msg("ordinary Wasm sibling guard passed\n");
  int pid=sc(220,child,42,17);
  check(pid>0);
  check(sc(260,pid,&status,0)==pid);
  check(status==0);
  check(mm(1,checkdata,0,4096)==0);
  check(checkdata[0]==1);
  msg("guest-mm-test PASS\n");
  sc(93,0,0,0);
}
