// Block inside guest Linux before the first invocation. Only the local
// connection and request bytes are prepared. Write no HTTP until reseeded.
__attribute__((import_module("linux"), import_name("syscall")))
extern int call(int,int,int,int,int,int,int);
#define SYS(n,a,b,c) call(n,(int)(a),(int)(b),(int)(c),0,0,0)
#define OUT(s) SYS(64,1,s,sizeof(s)-1)
static int number(char ch) {
    if (ch>='0' && ch<='9') return ch-'0';
    if (ch>='a' && ch<='f') return ch-'a'+10;
    return -1;
}
static int activate(void) {
    char request[512], wire[129], seed[64], reply[256];
    int fd=SYS(56,-100,"/run/request",0);
    int n=SYS(63,fd,request,sizeof(request));
    SYS(57,fd,0,0);
    SYS(35,-100,"/run/request",0);
    if(n<40||n==sizeof(request))return 1;
    int port=0,first=0;
    while(first<n && request[first]>='0' && request[first]<='9'){
        port=port*10+request[first++]-'0';
        if(port>65535)return 2;
    }
    if(!port||first>=n||request[first++]!='\n')return 2;
    unsigned char addr[16]={2,0,port>>8,port,127,0,0,1};
    int sock=SYS(198,2,1,0);
    if(sock<0||SYS(203,sock,addr,16))return 3;
    OUT("OC_PARKED\n");
    int got=0;
    while(got<sizeof wire){
        int part=SYS(63,0,wire+got,sizeof(wire)-got);
        if(part<=0)return 4;
        got+=part;
    }
    if(wire[128]!='\n')return 4;
    for(int i=0;i<64;i++){
        int a=number(wire[2*i]),b=number(wire[2*i+1]);
        if(a<0||b<0)return 5;
        seed[i]=16*a+b;
    }
    fd=SYS(56,-100,"/dev/random",1);
    if(fd<0||SYS(64,fd,seed,64)!=64||SYS(29,fd,0x5207,0))return 6;
    OUT("OC_SEEDED\n");
    if(SYS(64,sock,request+first,n-first)!=n-first)return 7;
    got=0;
    while(got<13){
        int part=SYS(63,sock,reply+got,sizeof(reply)-got);
        if(part<=0)return 8;
        got+=part;
    }
    const char ok[]="HTTP/1.1 200 ";
    for(int i=0;i<sizeof(ok)-1;i++)if(reply[i]!=ok[i])return 9;
    OUT("OC_AUTH=200\n");
    return 0;
}
__attribute__((export_name("_start"))) void start(void) {
    int rc=activate();
    if(rc){char msg[]="OC_FAILURE=0\n"; msg[11]+=rc; SYS(64,1,msg,sizeof(msg)-1);}
    SYS(93,rc,0,0);
}
