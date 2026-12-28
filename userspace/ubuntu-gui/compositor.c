// XComposite manager for Kiln's little-endian arm64 guest. Xvfb still owns
// input, drawing and stacking. Only the browser draws the final scene.
#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/Xutil.h>
#include <X11/extensions/Xcomposite.h>
#include <X11/extensions/Xdamage.h>
#include <X11/extensions/Xfixes.h>
#include <X11/extensions/shape.h>
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

enum { UPDATE=1, ALLOCATE, RELEASE, PRESENT, SHAPE };
enum { MAX_LAYERS=256, MAX_SIZE=4096, MAX_RECTS=4096 };
typedef struct {
    Window win;
    Drawable source;
    Damage damage;
    int x, y, w, h, border;
    int dirty, full, reshape, invalid;
} Layer;

static Display *d;
static int fd, damage_event, shape_event;
static XserverRegion parts;
static Atom wallpaper;
static Layer layers[MAX_LAYERS];
static int count;

static void fail(const char *msg) {
    fprintf(stderr, "kiln-compositor: %s\n", msg);
    exit(1);
}

static void send_all(const void *data, size_t left) {
    const unsigned char *p=data;
    while(left) {
        ssize_t n=send(fd,p,left,MSG_NOSIGNAL);
        if(n<0 && errno==EINTR) continue;
        if(n<=0) fail("display disconnected");
        left-=n;
        p+=n;
    }
}

static void header(int op, Window win, int x, int y, uint32_t w, uint32_t h) {
    uint32_t words[]={op,win,x,y,w,h};
    send_all(words,sizeof words);
}

static int connect_host(void) {
    int s=socket(AF_VSOCK,SOCK_STREAM|SOCK_CLOEXEC,0);
    struct sockaddr_vm host={.svm_family=AF_VSOCK,.svm_cid=VMADDR_CID_HOST,.svm_port=4292};
    if(s<0 || connect(s,(struct sockaddr *)&host,sizeof host)) fail("vsock unavailable");
    unsigned char ready;
    ssize_t n;
    do { n=recv(s,&ready,1,0); } while(n<0 && errno==EINTR);
    if(n!=1 || ready!=1) fail("GPU compositor unavailable");
    return s;
}

static Layer *lookup(Window win) {
    for(int i=0;i<count;i++) if(layers[i].win==win) return &layers[i];
    return NULL;
}

// Rebuild in XQueryTree order. Keep existing pixmaps on moves and restacks.
// Remaps and resizes replace the backing store even if the final size matches.
static void restack(void) {
    Window root=DefaultRootWindow(d), parent, ignored, *children=NULL;
    unsigned int n;
    Layer next[MAX_LAYERS];
    int used=0;
    size_t pixels=0;
    // Snapshot geometry and name pixmaps atomically. Never wait for the
    // browser under this grab, including when the transport is backpressured.
    XGrabServer(d);
    if(!XQueryTree(d,root,&ignored,&parent,&children,&n)) fail("XQueryTree failed");
    for(unsigned int i=0;i<=n;i++) {
        Window win=i ? children[i-1] : root;
        XWindowAttributes a;
        if(!XGetWindowAttributes(d,win,&a) || a.class==InputOnly || a.map_state!=IsViewable) continue;
        int b=a.border_width, w=a.width+2*b, h=a.height+2*b;
        pixels+=(size_t)w*h;
        if(used==MAX_LAYERS || w>MAX_SIZE || h>MAX_SIZE || pixels>64*1024*1024 ||
           a.visual->red_mask!=0xff0000 || a.visual->green_mask!=0xff00 ||
           a.visual->blue_mask!=0xff) fail("unsupported scene");
        Layer *old=lookup(win), *l=&next[used++];
        if(old && !old->invalid && old->w==w && old->h==h && old->border==b) {
            *l=*old;
            old->win=None;
        } else {
            *l=(Layer){.win=win,.w=w,.h=h,.border=b,.full=1,.dirty=1,.reshape=i!=0};
            if(i) XShapeSelectInput(d,win,ShapeNotifyMask);
            l->source=i ? XCompositeNameWindowPixmap(d,win) : root;
            l->damage=XDamageCreate(d,win,XDamageReportNonEmpty);
        }
        l->x=a.x;
        l->y=a.y;
    }
    if(children) XFree(children);
    XUngrabServer(d);
    XFlush(d);
    for(int i=0;i<count;i++) {
        Layer *l=&layers[i];
        if(!l->win) continue;
        XDamageDestroy(d,l->damage);
        if(l->win!=root) XFreePixmap(d,l->source);
        header(RELEASE,l->win,0,0,0,0);
    }
    int initial=!count;
    count=used;
    for(int i=0;i<count;i++) {
        layers[i]=next[i];
        Layer *l=&layers[i];
        if(l->full && (i || initial)) header(ALLOCATE,l->win,0,0,l->w,l->h);
    }
}

static void shape(Layer *l) {
    l->reshape=0;
    Bool bounded, clipped;
    int x,y;
    unsigned int w,h;
    if(!XShapeQueryExtents(d,l->win,&bounded,&x,&y,&w,&h,&clipped,&x,&y,&w,&h)) return;
    if(!bounded) {
        if(!l->full) header(SHAPE,l->win,0,0,UINT32_MAX,0);
        return;
    }
    int n=0,order;
    XRectangle *r=XShapeGetRectangles(d,l->win,ShapeBounding,&n,&order);
    if(n>MAX_RECTS) fail("shape too complex");
    uint32_t rects[MAX_RECTS][4];
    int used=0;
    for(int i=0;i<n;i++) {
        int x1=r[i].x+l->border, y1=r[i].y+l->border;
        int x2=x1+r[i].width, y2=y1+r[i].height;
        if(x1<0) x1=0;
        if(y1<0) y1=0;
        if(x2>l->w) x2=l->w;
        if(y2>l->h) y2=l->h;
        if(x2<=x1 || y2<=y1) continue;
        uint32_t *out=rects[used++];
        out[0]=x1; out[1]=y1; out[2]=x2-x1; out[3]=y2-y1;
    }
    if(r) XFree(r);
    header(SHAPE,l->win,0,0,used,0);
    send_all(rects,used*sizeof rects[0]);
}

// JWM publishes the wallpaper pixmap even when the redirected root
// itself still contains the pre-compositor image. Tile it as X would.
static XImage *background(int x, int y, int w, int h) {
    Atom type;
    int format;
    unsigned long n,after;
    unsigned char *data=NULL;
    Window root=DefaultRootWindow(d),owner;
    Pixmap tile=None;
    if(XGetWindowProperty(d,root,wallpaper,0,1,False,XA_PIXMAP,&type,&format,
                          &n,&after,&data)==Success && type==XA_PIXMAP && format==32 && n==1)
        tile=*(Pixmap *)data;
    if(data) XFree(data);
    int tx,ty;
    unsigned int tw,th,b,depth;
    if(!tile || tile==root || !XGetGeometry(d,tile,&owner,&tx,&ty,&tw,&th,&b,&depth)
       || depth!=(unsigned int)DefaultDepth(d,DefaultScreen(d))) return NULL;
    if(tw>=(unsigned int)(x+w) && th>=(unsigned int)(y+h))
        return XGetImage(d,tile,x,y,w,h,AllPlanes,ZPixmap);
    Pixmap target=XCreatePixmap(d,root,w,h,depth);
    XGCValues values={.fill_style=FillTiled,.tile=tile,.ts_x_origin=-x,.ts_y_origin=-y};
    GC gc=XCreateGC(d,target,GCFillStyle|GCTile|GCTileStipXOrigin|GCTileStipYOrigin,&values);
    XFillRectangle(d,target,gc,0,0,w,h);
    XImage *img=XGetImage(d,target,0,0,w,h,AllPlanes,ZPixmap);
    XFreeGC(d,gc);
    XFreePixmap(d,target);
    return img;
}

static int update(Layer *l) {
    l->dirty=0;
    XDamageSubtract(d,l->damage,None,parts);
    int x=0,y=0,w=l->w,h=l->h;
    if(!l->full) {
        XRectangle box={0};
        int n;
        XRectangle *rects=XFixesFetchRegionAndBounds(d,parts,&n,&box);
        if(rects) XFree(rects);
        if(!box.width || !box.height) return 0;
        x=box.x+l->border; y=box.y+l->border;
        w=box.width; h=box.height;
        // A resize may race the read. Our named pixmap still refers
        // to the old dimensions until the next ConfigureNotify.
        if(x<0 || y<0 || x+w>l->w || y+h>l->h) return 0;
    }
    XImage *img=l==layers ? background(x,y,w,h) : NULL;
    if(!img) img=XGetImage(d,l->source,x,y,w,h,AllPlanes,ZPixmap);
    if(!img || img->bits_per_pixel!=32 || img->byte_order!=LSBFirst ||
       img->bytes_per_line!=4*w) fail("unsupported pixmap");
    header(UPDATE,l->win,x,y,w,h);
    send_all(img->data,(size_t)w*h*4);
    XDestroyImage(img);
    l->full=0;
    return 1;
}

static int event(XEvent *e) {
    if(e->xany.send_event) return 0;
    // JWM sets the root background and clears it. Xvfb may report no
    // root damage for that clear under manual subwindow redirection.
    if(e->type==PropertyNotify && e->xproperty.atom==wallpaper && count) {
        layers[0].dirty=layers[0].full=1;
    } else if(e->type==damage_event+XDamageNotify) {
        XDamageNotifyEvent *ev=(XDamageNotifyEvent *)e;
        Layer *l=lookup(ev->drawable);
        if(l && l->damage==ev->damage) l->dirty=1;
    } else if(e->type==shape_event+ShapeNotify) {
        XShapeEvent *ev=(XShapeEvent *)e;
        Layer *l=lookup(ev->window);
        if(l && ev->kind==ShapeBounding) l->reshape=1;
    } else if(e->type==ConfigureNotify) {
        XConfigureEvent *ev=&e->xconfigure;
        Layer *l=lookup(ev->window);
        if(l && (ev->width+2*l->border!=l->w || ev->height+2*l->border!=l->h ||
                 ev->border_width!=l->border)) l->invalid=1;
        return 1;
    } else if(e->type==UnmapNotify || e->type==DestroyNotify || e->type==ReparentNotify) {
        Window win=e->type==UnmapNotify ? e->xunmap.window :
                   e->type==DestroyNotify ? e->xdestroywindow.window : e->xreparent.window;
        Layer *l=lookup(win);
        if(l) l->invalid=1;
        return 1;
    }
    return e->type==MapNotify || e->type==CirculateNotify;
}

// A destroyed window also destroys its damage handle. Outstanding shape
// queries and damage requests may race the corresponding DestroyNotify.
static int damage_error;
static int xerror(Display *display, XErrorEvent *e) {
    (void)display;
    if(e->error_code!=BadWindow && e->error_code!=BadDrawable && e->error_code!=damage_error+BadDamage)
        fail("unexpected X11 error");
    return 0;
}

int main(void) {
    fd=connect_host();
    d=XOpenDisplay(NULL);
    if(!d) fail("cannot open display");
    int err,major,minor;
    if(!XCompositeQueryExtension(d,&major,&err) || !XCompositeQueryVersion(d,&major,&minor) ||
       (major==0 && minor<2) || !XDamageQueryExtension(d,&damage_event,&damage_error) ||
       !XShapeQueryExtension(d,&shape_event,&err) || !XFixesQueryExtension(d,&major,&err))
        fail("missing X11 extension");
    Window root=DefaultRootWindow(d);
    wallpaper=XInternAtom(d,"_XROOTPMAP_ID",False);
    XSelectInput(d,root,SubstructureNotifyMask|PropertyChangeMask);
    XCompositeRedirectSubwindows(d,root,CompositeRedirectManual);
    parts=XFixesCreateRegion(d,NULL,0);
    XSync(d,False);
    XSetErrorHandler(xerror);
    int changed=1;
    for(;;) {
        if(!changed && !XPending(d)) {
            struct pollfd sockets[]={{ConnectionNumber(d),POLLIN,0},{fd,POLLIN,0}};
            if(poll(sockets,2,-1)<0) {
                if(errno==EINTR) continue;
                fail("poll failed");
            }
            if(sockets[1].revents) fail("display disconnected");
        }
        int pending=XPending(d);
        while(pending-->0) {
            XEvent e;
            XNextEvent(d,&e);
            changed|=event(&e);
        }
        if(changed) restack();
        uint32_t stack[MAX_LAYERS][3];
        for(int i=0;i<count;i++) {
            Layer *l=&layers[i];
            if(l->reshape) { shape(l); changed=1; }
            if(l->dirty) changed|=update(l);
            stack[i][0]=l->win; stack[i][1]=l->x; stack[i][2]=l->y;
        }
        if(changed) {
            header(PRESENT,0,0,0,count,0);
            send_all(stack,count*sizeof stack[0]);
        }
        changed=0;
    }
}
