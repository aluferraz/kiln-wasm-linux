// A deterministic integer workload large enough for multiple tier transitions.
typedef unsigned long u64;
static long svc(long n, long arg, const void *buf, long length) {
  register long no asm("x8")=n;
  register long a asm("x0")=arg;
  register const void *b asm("x1")=buf;
  register long c asm("x2")=length;
  asm volatile("svc #0":"+r"(a):"r"(no),"r"(b),"r"(c):"memory");
  return a;
}
void _start(void){
  u64 value=1;
  for(unsigned i=0;i<2000000;i++){
    value=(value*6364136223846793005UL+1442695040888963407UL);
    value^=value>>27;
  }
  char text[17];
  for(int i=0;i<16;i++)text[i]="0123456789abcdef"[(value>>(60-4*i))&15];
  text[16]='\n';
  svc(64,1,text,17);
  svc(93,0,0,0);
}
