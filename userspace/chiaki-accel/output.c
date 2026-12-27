// Kiln media sink for the Linux Qt application. Uses the normal Chiaki session
// transport, discovery, settings and registration. No credentials cross vsock.
#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <unistd.h>
#include <poll.h>
#include <chiaki/session.h>

static pthread_mutex_t output_lock=PTHREAD_MUTEX_INITIALIZER;
static int channel=-1;
static ChiakiSession *owner;
static pthread_t reader;

static bool ready(void){
    struct pollfd p={channel,POLLIN,0};
    uint8_t magic=0;
    return poll(&p,1,10000)>0 && read(channel,&magic,1)==1 && magic==1;
}
static int send_all(const void *p,size_t n){
    const uint8_t *b=p;
    while(n){
        ssize_t r=send(channel,b,n,MSG_NOSIGNAL);
        if(r<0 && errno==EINTR)continue;
        if(r<=0)return 0;
        b+=r;
        n-=r;
    }
    return 1;
}
static bool packet(uint8_t type,const void *data,size_t n){
    if(!n || n>4194304)return false;
    uint8_t header[5]={type,n,n>>8,n>>16,n>>24};
    pthread_mutex_lock(&output_lock);
    bool ok=send_all(header,5) && send_all(data,n);
    if(!ok)shutdown(channel,SHUT_RDWR);
    pthread_mutex_unlock(&output_lock);
    return ok;
}
static bool video(uint8_t *data,size_t n,int32_t lost,bool recovered,void *user){
    return packet('V',data,n);
}
static void audio(uint8_t *data,size_t n,void *user){
    packet('A',data,n);
}
static void *input(void *arg){
    ChiakiSession *s=arg;
    ChiakiControllerState state;
    chiaki_controller_state_set_idle(&state);
    uint8_t buf[14];
    size_t used=0;
    for(;;){
        ssize_t r=read(channel,buf+used,sizeof buf-used);
        if(r<0 && errno==EINTR)continue;
        if(r<=0)break;
        used+=r;
        if(used<sizeof buf)continue;
        used=0;
        memcpy(&state.buttons,buf,4);
        state.l2_state=buf[4];state.r2_state=buf[5];
        memcpy(&state.left_x,buf+6,2);
        memcpy(&state.left_y,buf+8,2);
        memcpy(&state.right_x,buf+10,2);
        memcpy(&state.right_y,buf+12,2);
        chiaki_session_set_controller_state(s,&state);
    }
    chiaki_controller_state_set_idle(&state);
    chiaki_session_set_controller_state(s,&state);
    return NULL;
}
static void detach(ChiakiSession *s){
    if(owner!=s)return;
    shutdown(channel,SHUT_RDWR);
    pthread_join(reader,NULL);
    close(channel);
    channel=-1;
    owner=NULL;
}
static int attach(ChiakiSession *s){
    if(owner)return 0;
    struct sockaddr_vm addr={.svm_family=AF_VSOCK,.svm_cid=VMADDR_CID_HOST,.svm_port=4295};
    channel=socket(AF_VSOCK,SOCK_STREAM|SOCK_CLOEXEC,0);
    if(channel<0)return 0;
    if(connect(channel,(struct sockaddr *)&addr,sizeof addr) || !ready() ||
       pthread_create(&reader,NULL,input,s)){
        close(channel);
        channel=-1;
        return 0;
    }
    owner=s;
    ChiakiAudioSink sink={.frame_cb=audio};
    chiaki_session_set_audio_sink(s,&sink);
    chiaki_session_set_video_sample_cb(s,video,NULL);
    return 1;
}

#ifndef KILN_MEDIA_TEST
ChiakiErrorCode __real_chiaki_session_init(ChiakiSession *,ChiakiConnectInfo *,ChiakiLog *);
ChiakiErrorCode __real_chiaki_session_start(ChiakiSession *);
void __real_chiaki_session_fini(ChiakiSession *);

ChiakiErrorCode __wrap_chiaki_session_init(ChiakiSession *s,ChiakiConnectInfo *info,ChiakiLog *log){
    if(getenv("KILN_WEBGPU")){
        chiaki_connect_video_profile_preset(&info->video_profile,
            CHIAKI_VIDEO_RESOLUTION_PRESET_720p,CHIAKI_VIDEO_FPS_PRESET_60);
        info->video_profile.codec=CHIAKI_CODEC_H264;
    }
    return __real_chiaki_session_init(s,info,log);
}
ChiakiErrorCode __wrap_chiaki_session_start(ChiakiSession *s){
    if(getenv("KILN_WEBGPU") && !attach(s))return CHIAKI_ERR_CONNECTION_REFUSED;
    ChiakiErrorCode err=__real_chiaki_session_start(s);
    if(err)detach(s);
    return err;
}
void __wrap_chiaki_session_fini(ChiakiSession *s){
    detach(s);
    __real_chiaki_session_fini(s);
}
#endif
