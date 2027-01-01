// Private Linux guest control service. Stream framing is local to the VM.
#define _GNU_SOURCE
#include <sys/socket.h>
#include <sys/wait.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sched.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <utmp.h>

enum {START=1,INPUT,FIN,SIGNAL,RESIZE,READY,OUTPUT,ERRORS,EXIT,FAIL};
enum {MAX_FRAME=65536, MAX_ARGS=2048};
struct header { uint32_t kind, size; };
struct addr { uint16_t family,reserved; uint32_t port,cid,pad; };
static int stream;
static char buffer[MAX_FRAME], *command[MAX_ARGS], *cwd;
static int channel[3], remote[3], launch[2];
static int tty;
static _Alignas(16) char clone_stack[256*1024];

static int copy_all(int fd,void *buf,size_t len,int writing){
  while(len){
    ssize_t n=writing?write(fd,buf,len):read(fd,buf,len);
    if(n<0&&errno==EINTR)continue;
    if(n<=0)return -1;
    buf=(char*)buf+n;
    len-=n;
  }
  return 0;
}
static int frame(int type,void *bytes,size_t n){
  struct header h={type,n};
  return copy_all(stream,&h,sizeof h,1)||copy_all(stream,bytes,n,1);
}
static int receive(struct header *h){
  if(copy_all(stream,h,sizeof *h,0)||h->size>MAX_FRAME)return -1;
  return copy_all(stream,buffer,h->size,0);
}
static int launch_failed(int stage){
  int error[2]={stage,errno};
  copy_all(launch[1],error,sizeof error,1);
  return 125;
}
static int child(void *unused){
  close(launch[0]);
  signal(SIGPIPE,SIG_DFL);
  if(tty){
    if(login_tty(remote[0]))return launch_failed(1);
  }else{
    if(setpgid(0,0))return launch_failed(1);
    for(int i=0;i<3;i++)if(dup2(remote[i],i)<0)return launch_failed(1);
  }
  if(chdir(cwd)<0)return launch_failed(2);
  execvp(command[0],command);
  return launch_failed(3);
}
static int setup(struct header *h){
  if(h->kind!=START||h->size<16||buffer[h->size-1]!=0)return -1;
  uint32_t options[4];
  memcpy(options,buffer,sizeof options);
  tty=options[0];
  if(options[3]>MAX_ARGS)return -1;
  char *ptr=buffer+16,*end=buffer+h->size;
  if(ptr>=end||*ptr!='/')return -1;
  cwd=ptr;ptr+=strlen(ptr)+1;
  for(unsigned i=0;i<options[3];i++){
    if(ptr>=end)return -1;
    char *value=strchr(ptr,'=');
    if(!value||value==ptr)return -1;
    *value++=0;
    if(setenv(ptr,value,1)<0)return -1;
    ptr=value+strlen(value)+1;
  }
  int count=0;
  while(ptr<end){
    if(count>=MAX_ARGS-1)return -1;
    command[count++]=ptr;
    ptr+=strlen(ptr)+1;
  }
  if(!count)return -1;
  command[count]=NULL;
  if(tty){
    struct winsize size={.ws_row=options[2],.ws_col=options[1]};
    if(openpty(&channel[0],&remote[0],NULL,NULL,&size)<0)return -1;
    fcntl(channel[0],F_SETFD,FD_CLOEXEC);
    channel[1]=channel[0];channel[2]=-1;remote[1]=remote[2]=-1;
  }else{
    for(int i=0;i<3;i++){
      int p[2];
      if(pipe2(p,O_CLOEXEC))return -1;
      channel[i]=p[i?0:1];remote[i]=p[i?1:0];
    }
  }
  return pipe2(launch,O_CLOEXEC);
}
// Do not block a child writing a full output pipe while stdin is pending.
static int relay(pid_t pid){
  char incoming[MAX_FRAME];
  size_t count=0,off=0;
  int status=0,ended=0;
  fcntl(channel[0],F_SETFL,O_NONBLOCK);
  while(1){
    if(!ended && waitpid(pid,&status,WNOHANG)==pid)ended=1;
    if(ended && channel[1]<0 && channel[2]<0)break;
    struct pollfd p[4]={{count==0?stream:-1,POLLIN,0},{channel[1],POLLIN,0},
      {channel[2],POLLIN,0},{count?channel[0]:-1,POLLOUT,0}};
    int n=poll(p,4,50);
    if(n<0){if(errno==EINTR)continue;break;}
    for(int i=1;i<=2;i++){
      if(!p[i].revents)continue;
      ssize_t len=read(p[i].fd,buffer,16384);
      if(len>0){
        if(frame(i==1?OUTPUT:ERRORS,buffer,len))return -1;
      }else if(!len||(errno!=EINTR&&errno!=EAGAIN)){
        close(channel[i]);channel[i]=-1;
        if(tty){channel[0]=-1;count=0;}
      }
    }
    if(p[3].revents&&count){
      ssize_t sent=write(channel[0],incoming+off,count);
      if(sent>0){count-=sent;off+=sent;}
      else if(sent<0&&errno!=EINTR&&errno!=EAGAIN)count=0;
    }
    if(!p[0].revents)continue;
    struct header h;
    if(receive(&h))return -1;
    if(h.kind==INPUT&&channel[0]>=0){memcpy(incoming,buffer,h.size);count=h.size;off=0;}
    if(h.kind==FIN&&!tty&&channel[0]>=0){close(channel[0]);channel[0]=-1;}
    if(h.kind==SIGNAL&&h.size==4&&!ended){
      int s;
      memcpy(&s,buffer,4);
      if(s>0&&s<65)kill(-pid,s);
    }
    if(h.kind==RESIZE&&tty&&h.size==8){
      uint32_t dim[2];
      memcpy(dim,buffer,8);
      struct winsize size={.ws_row=dim[1],.ws_col=dim[0]};
      ioctl(channel[0],TIOCSWINSZ,&size);
    }
  }
  if(!ended)return -1;
  int result[]={WIFEXITED(status)?WEXITSTATUS(status):-1,WIFSIGNALED(status)?WTERMSIG(status):0};
  return frame(EXIT,result,sizeof result);
}
static int session(void *unused){
  signal(SIGCHLD,SIG_DFL);
  struct header h;
  if(receive(&h)||setup(&h))return 125;
  char *stack=malloc(256*1024);
  if(!stack)return 125;
  int pid=clone(child,stack+256*1024,SIGCHLD,NULL);
  if(pid<0)return 125;
  close(launch[1]);
  for(int i=0;i<3;i++)if(remote[i]>=0)close(remote[i]);
  int error[2];
  if(!copy_all(launch[0],error,sizeof error,0))return frame(FAIL,error,sizeof error);
  if(frame(READY,&pid,sizeof pid)||relay(pid)){
    kill(-pid,SIGHUP);
    kill(-pid,SIGKILL);
  }
  return 0;
}
int main(void){
  int fd=socket(AF_VSOCK,SOCK_STREAM|SOCK_CLOEXEC,0);
  struct addr address={AF_VSOCK,0,4279,UINT32_MAX,0};
  if(fd<0||bind(fd,(void*)&address,sizeof address)||listen(fd,16))return 1;
#ifdef KILN_SESSION_READY
  if(write(1,"kiln# ",6)!=6)return 1;
#endif
  signal(SIGCHLD,SIG_IGN);
  signal(SIGPIPE,SIG_IGN);
  for(;;){
    socklen_t len=sizeof address;
    stream=accept4(fd,(void*)&address,&len,SOCK_CLOEXEC);
    if(stream<0){if(errno==EINTR)continue;return 1;}
    if(address.cid==2)clone(session,clone_stack+sizeof clone_stack,SIGCHLD,NULL);
    close(stream);
  }
}
