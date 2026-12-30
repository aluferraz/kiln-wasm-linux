// A static guest probe exercises Linux's ordinary AArch64 API. Its only
// libc.so.6 mapping is the test's own mapping of the read-only distro file.
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define check(x) do { if (!(x)) { fprintf(stderr, "line %d: %s\n", __LINE__, #x); exit(1); } } while (0)
enum { page = 4096 };

static int mapped(const char *name) {
  char maps[65536];
  int fd = open("/proc/self/maps", O_RDONLY);
  check(fd >= 0);
  size_t used = 0;
  while (used + 1 < sizeof maps) {
    ssize_t got = read(fd, maps + used, sizeof maps - 1 - used);
    check(got >= 0);
    if (!got) break;
    used += got;
  }
  maps[used] = '\0';
  close(fd);
  return strstr(maps, name) != NULL;
}

int main(int argc, char **argv) {
  const char *src = "/usr/lib/aarch64-linux-gnu/libc.so.6";
  const char *flag = getenv("KILN_PRIVATE_FILE_MAP");
  int enabled = flag && !strcmp(flag, "1");
  int fd = open(src, O_RDONLY);
  struct stat st;
  check(fd >= 0 && !fstat(fd,&st) && st.st_size > 300*page);
  const size_t length = st.st_size;
  if(argc==2 && !strcmp(argv[1],"sparse")){
    // Exercise the pread-vs-demand difference, not CPU-bound application
    // startup. Touch only three pages of each independent ELF mapping.
    const int copies=16;
    const uint8_t *images[copies];
    unsigned checksum=0;
    for(int i=0;i<copies;i++) {
      images[i]=mmap(NULL,length,PROT_READ,MAP_PRIVATE,fd,0);
      check(images[i]!=MAP_FAILED);
      checksum+=images[i][0]+images[i][length/2]+images[i][length-1];
    }
    check(checksum>0);
    close(fd);
    for(int i=0;i<copies;i++) check(!munmap((void*)images[i],length));
    printf("sparse %zu bytes, checksum %u\n",copies*length,checksum);
    return 0;
  }
  uint8_t expected[3], end;
  for(int i=0;i<3;i++) check(pread(fd,expected+i,1,i*page)==1);
  check(pread(fd,&end,1,length-1)==1);
  uint8_t *m = mmap(NULL,length,PROT_NONE,MAP_PRIVATE,fd,0);
  check(m != MAP_FAILED);
  check(mapped("libc.so.6") == enabled);
  close(fd);
  // Closing the descriptor and changing an untouched page's protections
  // must preserve the file reference and effect of the first page fault.
  check(!mprotect(m,length,PROT_READ|PROT_WRITE));
  check(m[0]==expected[0] && m[length-1]==end);
  m[0]^=0x55;
  uint8_t parent=m[0];
  check(!mprotect(m,page,PROT_READ));
  // Force the modified frame out of the 1 MiB cache.
  volatile uint8_t sum=0;
  for(size_t n=page;n<length;n+=page) sum^=m[n];
  check(m[0]==parent);
  check(!mprotect(m,page,PROT_READ|PROT_WRITE));
  pid_t child=fork();
  check(child>=0);
  if(!child){
    m[0]^=0xff;
    m[page]^=0xff;
    for(size_t n=2*page;n<length;n+=page) sum^=m[n];
    _exit(m[0]==(uint8_t)(parent^0xff)&&m[page]==(uint8_t)(expected[1]^0xff)?0:3);
  }
  int status;
  check(waitpid(child,&status,0)==child && WIFEXITED(status) && !WEXITSTATUS(status));
  check(m[0]==parent && m[page]==expected[1]);
  // Split a file-backed range, replace one page, then unmap across the split.
  check(mmap(m+page,page,3,MAP_ANONYMOUS|MAP_FIXED|MAP_PRIVATE,-1,0)==m+page);
  check(!m[page] && m[0]==parent && m[2*page]==expected[2]);
  fd=open(src,O_RDONLY);
  uint8_t actual;
  check(fd>=0 && pread(fd,&actual,1,0)==1 && actual==expected[0]);
  check(mmap(m+page,page,3,MAP_PRIVATE|MAP_FIXED,fd,page)==m+page);
  check(m[page]==expected[1]);
  // Executing COW code must not change the backing library or reuse stale JIT slots.
  for(int i=1;i<=2;i++){
    check(!mprotect(m+page,page,PROT_READ|PROT_WRITE));
    ((uint32_t *)(m+page))[0]=0x52800000u|((unsigned)i<<5); // MOV W0, #i
    ((uint32_t *)(m+page))[1]=0xd65f03c0u; // RET
    check(!mprotect(m+page,page,PROT_READ|PROT_EXEC));
    check(((int(*)(void))(m+page))()==i);
  }
  check(pread(fd,&actual,1,page)==1 && actual==expected[1]);
  close(fd);
  check(!munmap(m,length) && !mapped("libc.so.6"));
  // Mutable files must take the conservative path, even when reopened read-only.
  const char *name="/tmp/private-file-data";
  fd=open(name,O_RDWR|O_CREAT|O_EXCL,0600);
  check(fd>=0 && write(fd,"K",1)==1);
  close(fd);
  fd=open(name,O_RDONLY);
  m=mmap(NULL,page,PROT_READ,MAP_PRIVATE,fd,0);
  check(m!=MAP_FAILED && m[0]=='K' && m[1]==0 && !mapped("private-file-data"));
  close(fd);
  check(!unlink(name) && !munmap(m,page));
  printf("private mapping mode=%d, COW, eviction, partial remap, ELF and fallback passed\n",enabled);
  return 0;
}
