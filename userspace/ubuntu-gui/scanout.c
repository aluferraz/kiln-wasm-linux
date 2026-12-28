// Send the initial X11 root and coalesced damaged rectangles to the viewer.
// The guest connects to the browser, never to a listening network port.
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/Xdamage.h>
#include <X11/extensions/Xfixes.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

static void fail(const char *msg) { perror(msg); exit(1); }

static void send_all(int fd, const void *data, size_t left) {
    const unsigned char *p=data;
    while(left) {
        ssize_t n=send(fd,p,left,MSG_NOSIGNAL);
        if(n<0 && errno==EINTR) continue;
        if(n<=0) fail("display disconnected");
        left-=n;
        p+=n;
    }
}

int main(void) {
    Display *d=XOpenDisplay(NULL);
    if(!d) fail("XOpenDisplay");
    int base,error;
    if(!XDamageQueryExtension(d,&base,&error)) fail("XDamage");
    Window root=DefaultRootWindow(d);
    int screen=DefaultScreen(d),w=DisplayWidth(d,screen),h=DisplayHeight(d,screen);
    if(w<=0 || w>1920 || h<=0 || h>1080) return 1;
    Damage damage=XDamageCreate(d,root,XDamageReportNonEmpty);
    XserverRegion region=XFixesCreateRegion(d,NULL,0);
    int fd=socket(AF_VSOCK,SOCK_STREAM|SOCK_CLOEXEC,0);
    if(fd<0)fail("display socket");
    struct sockaddr_vm host={.svm_family=AF_VSOCK,.svm_cid=VMADDR_CID_HOST,.svm_port=4291};
    if(connect(fd,(struct sockaddr *)&host,sizeof host))fail("connect display");
    uint32_t dimensions[]={w,h};
    send_all(fd,dimensions,sizeof dimensions);
    int first=1;
    for(;;){
        if(!first){
            XEvent ev;
            do { XNextEvent(d,&ev); } while(ev.type!=base+XDamageNotify);
        }
        XDamageSubtract(d,damage,None,region);
        int count;
        XRectangle bounds;
        XRectangle *rects=XFixesFetchRegionAndBounds(d,region,&count,&bounds);
        if(rects)XFree(rects);
        if(first){bounds=(XRectangle){0,0,w,h};first=0;}
        if(!bounds.width || !bounds.height)continue;
        if(bounds.x<0 || bounds.y<0 || bounds.x+bounds.width>w || bounds.y+bounds.height>h)return 1;
        XImage *image=XGetImage(d,root,bounds.x,bounds.y,bounds.width,bounds.height,AllPlanes,ZPixmap);
        if(!image || image->bits_per_pixel!=32 || image->byte_order!=LSBFirst ||
           image->bytes_per_line!=4*bounds.width || image->red_mask!=0xff0000 ||
           image->green_mask!=0xff00 || image->blue_mask!=0xff)return 1;
        uint32_t header[]={bounds.x,bounds.y,bounds.width,bounds.height};
        send_all(fd,header,sizeof header);
        send_all(fd,image->data,(size_t)image->bytes_per_line*image->height);
        XDestroyImage(image);
    }
}
