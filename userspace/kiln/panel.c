// Keyboard and pointer driven X11 panel for the Kiln bspwm session.
#define _POSIX_C_SOURCE 200809L
#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <poll.h>
#include <signal.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

static int W=1024;
enum { H=44, FG=0xecf0f9, DIM=0xaab7cf };
typedef struct { unsigned long paper,hot,horizon,land; const char *border; } Theme;
static const Theme themes[]={
    {0x161b22,0xff9469,0x203242,0x263544,"#ff9469"},
    {0x142526,0x7fecd4,0x27554b,0x284643,"#7fecd4"},
    {0x201d30,0xc5a4ff,0x553864,0x423857,"#c5a4ff"}
};
static int theme=0;
#define PAPER themes[theme].paper
#define HOT themes[theme].hot
static Pixmap backdrop;
static Display *d;
static Window bar,root;
static GC gc;
static Atom current;
static int desk,hover=-1;
typedef struct { int x,w; const char *label,*action; KeySym key; } Item;
static Item items[]={
 {120,36,"1","1",XK_1},{158,36,"2","2",XK_2},{196,36,"3","3",XK_3},{234,36,"4","4",XK_4},
 {296,116,"+ Terminal","terminal",XK_Return},{416,78,"Files","files",XK_f},
 {498,88,"Editor","editor",XK_e},{590,90,"System","monitor",XK_m},{686,114,"OpenCode","agent",XK_o},
 {824,54,"Float","float",XK_space},{972,42,"x","close",XK_q}
};
#define COUNT ((int)(sizeof(items)/sizeof(*items)))

static void fill(Drawable dest,int x,int y,int w,int h,unsigned long c){
    XSetForeground(d,gc,c); XFillRectangle(d,dest,gc,x,y,w,h);
}
static void text(int x,const char *s,unsigned long c){
    XSetForeground(d,gc,c); XDrawString(d,bar,gc,x,27,s,(int)strlen(s));
}
static void paint(void){
    fill(bar,0,0,W,H,PAPER);
    fill(bar,16,11,5,22,HOT);
    for(int i=0;i<11;i++){
        fill(bar,22+i,20-i,6,3,HOT);
        fill(bar,22+i,21+i,6,3,HOT);
    }
    if(W>480)text(48,"KILN",FG);
    if(W>480){fill(bar,104,12,1,20,0x34445a);fill(bar,282,12,1,20,0x34445a);}
    for(int i=0;i<COUNT;i++){
        const Item *b=&items[i];
        if(!b->w)continue;
        int active=i==desk;
        if(active||i==hover||i==8){
            unsigned long color=active?HOT:i==hover?0x39475b:0x283746;
            fill(bar,b->x+3,7,b->w-6,30,color);
            fill(bar,b->x,10,b->w,24,color);
        }
        text(b->x+(b->w-(int)strlen(b->label)*9)/2,b->label,active?PAPER:i==8?0x84e6c9:i==10?HOT:i<4?DIM:FG);
    }
    char buf[10]; time_t now=time(NULL);
    strftime(buf,sizeof(buf),"%H:%M",gmtime(&now)); text(904,buf,DIM);
    XFlush(d);
}
static void read_desk(void){
    Atom type; int format; unsigned long n,rest; unsigned char *val=NULL;
    if(XGetWindowProperty(d,root,current,0,1,False,XA_CARDINAL,&type,&format,&n,&rest,&val)==Success &&
            format==32 && n==1)desk=(int)*(unsigned long*)val;
    if(val)XFree(val);
}
static void change_theme(void);
static int at(int x){
    if(x>=0&&x<(W==480?40:104))return COUNT;
    for(int i=0;i<COUNT;i++)if(x>=items[i].x&&x<items[i].x+items[i].w)return i;
    return -1;
}
static void run(int i,int shift){
    if(i==COUNT){change_theme();return;}
    if(i<0||i>=COUNT)return;
    pid_t pid=fork();
    if(pid<0){perror("fork");return;}
    if(pid)return;
    close(ConnectionNumber(d));
    const char *arg=items[i].action;
    if(i<4 && shift)execlp("bspc","bspc","node","-d",arg,(char*)NULL);
    else if(i<4)execlp("bspc","bspc","desktop","-f",arg,(char*)NULL);
    else if(!strcmp(arg,"float"))execlp("bspc","bspc","node","-t","~floating",(char*)NULL);
    else if(!strcmp(arg,"close"))execlp("bspc","bspc","node","-c",(char*)NULL);
    else execlp("kiln-app","kiln-app",arg,(char*)NULL);
    perror(arg);_exit(127);
}
static void wallpaper(void){
    Pixmap p=XCreatePixmap(d,root,W,640,DefaultDepth(d,0));
    fill(p,0,0,W,640,0x101821);
    // Layered contours, rendered once by the Linux X server.
    for(int i=0;i<12;i++){
        unsigned long color=themes[theme].horizon+(unsigned long)i*0x020305;
        XPoint points[]={{0,520-i*22},{228,270-i*16},{431,374-i*15},
                        {641,158-i*8},{798,280-i*11},{1024,135-i*5},{1024,640},{0,640}};
        XSetForeground(d,gc,color);
        XFillPolygon(d,p,gc,points,8,Complex,CoordModeOrigin);
    }
    for(int i=0;i<9;i++){
        XPoint points[]={{0,352+i*19},{160,284+i*22},{632,554+i*12},{1024,320+i*23},{1024,640},{0,640}};
        XSetForeground(d,gc,themes[theme].land-i*0x020303);
        XFillPolygon(d,p,gc,points,6,Complex,CoordModeOrigin);
    }
    XSetWindowBackgroundPixmap(d,root,p);
    XChangeProperty(d,root,XInternAtom(d,"_XROOTPMAP_ID",False),XA_PIXMAP,32,PropModeReplace,(unsigned char*)&p,1);
    XClearWindow(d,root);
    if(backdrop)XFreePixmap(d,backdrop);
    backdrop=p;
}
static void border(void){
    pid_t pid=fork();
    if(pid!=0)return;
    close(ConnectionNumber(d));
    execlp("bspc","bspc","config","focused_border_color",themes[theme].border,(char*)NULL);
    _exit(127);
}
static void change_theme(void){
    theme=(theme+1)%3;
    FILE *out=fopen("/root/.kiln-theme.tmp","wx");
    if(out){
        fprintf(out,"%d\n",theme);
        if(!fclose(out))rename("/root/.kiln-theme.tmp","/root/.kiln-theme");
    }
    wallpaper();paint();border();
}
int main(void){
    signal(SIGCHLD,SIG_IGN);
    d=XOpenDisplay(NULL);
    if(!d)return 1;
    root=DefaultRootWindow(d);
    FILE *in=fopen("/root/.kiln-theme","r");
    if(in){int c=fgetc(in);if(c>='0'&&c<='2')theme=c-'0';fclose(in);}
    W=DisplayWidth(d,0);
    if(W==480){
        const int x[]={42,82,122,162,208,250,311,0,364,0,436};
        const int w[]={38,38,38,38,40,60,50,0,70,0,44};
        for(int i=0;i<COUNT;i++){items[i].x=x[i];items[i].w=w[i];}
        items[4].label="+"; items[6].label="Edit"; items[8].label="Agent";
    }
    current=XInternAtom(d,"_NET_CURRENT_DESKTOP",False);
    XSetWindowAttributes a={.override_redirect=True,.background_pixel=PAPER,
        .event_mask=ExposureMask|ButtonPressMask|PointerMotionMask|LeaveWindowMask};
    bar=XCreateWindow(d,root,0,0,W,H,0,CopyFromParent,InputOutput,CopyFromParent,
        CWOverrideRedirect|CWBackPixel|CWEventMask,&a);
    XStoreName(d,bar,"Kiln panel");
    gc=XCreateGC(d,bar,0,NULL);
    XFontStruct *font=XLoadQueryFont(d,"9x15");
    if(font)XSetFont(d,gc,font->fid);
    wallpaper();
    XSelectInput(d,root,PropertyChangeMask);
    for(int i=0;i<COUNT;i++){
        KeyCode k=XKeysymToKeycode(d,items[i].key);
        if(!k)continue;
        for(int j=0;j<(i<4?8:4);j++)
            XGrabKey(d,k,Mod1Mask|((j&1)?LockMask:0)|((j&2)?Mod2Mask:0)|((j&4)?ShiftMask:0),
                root,False,GrabModeAsync,GrabModeAsync);
    }
    XGrabKey(d,XKeysymToKeycode(d,XK_t),Mod1Mask,root,False,GrabModeAsync,GrabModeAsync);
    XMapRaised(d,bar);
    border();
    read_desk();paint();
    struct pollfd fd={.fd=ConnectionNumber(d),.events=POLLIN};
    for(;;){
        if(!XPending(d)&&poll(&fd,1,60000)==0){paint();continue;}
        XEvent e; XNextEvent(d,&e);
        if(e.type==Expose)paint();
        if(e.type==ButtonPress&&e.xbutton.button==1)run(at(e.xbutton.x),e.xbutton.state&ShiftMask);
        if(e.type==KeyPress){
            KeySym sym=XLookupKeysym(&e.xkey,0);
            if(sym==XK_t)change_theme();
            for(int i=0;i<COUNT;i++)if(items[i].key==sym)run(i,e.xkey.state&ShiftMask);
        }
        if(e.type==PropertyNotify&&e.xproperty.atom==current){read_desk();paint();}
        if(e.type==MotionNotify||e.type==LeaveNotify){
            int next=e.type==MotionNotify?at(e.xmotion.x):-1;
            if(hover!=next){hover=next;paint();}
        }
    }
}
