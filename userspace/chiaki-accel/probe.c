// Test-only producer. Uses the same compiled output callbacks in a real
// ARM64 guest without requiring a console or registration.
#define KILN_MEDIA_TEST
#include "output.c"
#include <stdio.h>
#include <time.h>
#include <poll.h>
static uint64_t now_us(void){
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return (uint64_t)t.tv_sec*1000000+t.tv_nsec/1000;
}
int main(void){
    uint8_t *data=malloc(4194304);
    uint32_t n,frames=0;
    if(!data || fread(&n,4,1,stdin)!=1 || n>4194304 || fread(data,1,n,stdin)!=n)return 1;
    struct sockaddr_vm addr={.svm_family=AF_VSOCK,.svm_cid=2,.svm_port=4295};
    channel=socket(AF_VSOCK,SOCK_STREAM,0);
    if(channel<0 || connect(channel,(struct sockaddr *)&addr,sizeof addr) || !ready())return 2;
    uint64_t start=now_us();
    unsigned offset=0;
    while(offset+5<=n){
        uint8_t kind=data[offset++];
        uint32_t size;
        memcpy(&size,&data[offset],4);
        offset+=4;
        if(size>n-offset)return 3;
        if(kind=='V'){
            int64_t delay=(int64_t)(start+frames*1000000ull/60)-now_us();
            if(delay>0)usleep(delay);
            if(!video(data+offset,size,0,false,NULL))return 4;
            frames++;
        }else audio(data+offset,size,NULL);
        offset+=size;
    }
    printf("Sent %u frames in %llu us\n",frames,(unsigned long long)(now_us()-start));
    uint8_t buf[14];unsigned used=0;
    struct pollfd pfd={channel,POLLIN,0};
    while(poll(&pfd,1,2500)>0){
        ssize_t r=read(channel,buf+used,14-used);
        if(r<=0)break;
        used+=r;
        if(used==14){
            used=0;
            if(buf[0]&1){puts("Cross received");usleep(300000);return 0;}
        }
    }
    return 5;
}
