// Drive Qt Quick without a native window surface. The browser receives paint
// commands, not a software-rasterized X11 framebuffer.
#include "paint.h"
#include <QSocketNotifier>
#include <QFile>
#include <QTimer>
#include <QWheelEvent>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <unistd.h>
#include <cerrno>

static bool useMenu() {
    static const bool enabled = qEnvironmentVariableIsSet("KILN_MENU");
    return enabled;
}

class BrowserMenu final : public QObject {
    QQuickWindow *window;
    QQuickRenderControl *control;
    QTimer refresh;
    int fd = -1;
    QPointF cursor;
    Qt::MouseButtons held;
    Qt::KeyboardModifiers modifiers;
    QByteArray incoming;
    std::unique_ptr<KilnPaintDevice> target;
    bool first = true;

    void input(quint32 type, quint32 a, quint32 b) {
        if (type == 1) {
            cursor = QPointF(qMin(a,1279u),qMin(b,799u));
            QMouseEvent e(QEvent::MouseMove,cursor,cursor,Qt::NoButton,held,modifiers);
            QCoreApplication::sendEvent(window,&e);
        } else if(type == 2 && a>=1 && a<=5) {
            if(a>=4) {
                if(b) {
                    QWheelEvent e(cursor,cursor,{},QPoint(0,a==4?120:-120),held,modifiers,Qt::NoScrollPhase,false);
                    QCoreApplication::sendEvent(window,&e);
                }
                return;
            }
            auto button=a==1?Qt::LeftButton:a==2?Qt::MiddleButton:Qt::RightButton;
            held.setFlag(button,b!=0);
            QMouseEvent e(b?QEvent::MouseButtonPress:QEvent::MouseButtonRelease,cursor,cursor,button,held,modifiers);
            QCoreApplication::sendEvent(window,&e);
        } else if(type==3){
            int key=0;
            QString text;
            switch(a){
            case 0xff08:key=Qt::Key_Backspace;break;
            case 0xff09:key=Qt::Key_Tab;break;
            case 0xff0d:key=Qt::Key_Return;text="\r";break;
            case 0xff1b:key=Qt::Key_Escape;break;
            case 0xffff:key=Qt::Key_Delete;break;
            case 0xff51:case 0xff52:case 0xff53:case 0xff54:key=Qt::Key_Left+(a-0xff51);break;
            case 0xffe1:key=Qt::Key_Shift;modifiers.setFlag(Qt::ShiftModifier,b!=0);break;
            case 0xffe3:key=Qt::Key_Control;modifiers.setFlag(Qt::ControlModifier,b!=0);break;
            case 0xffe9:key=Qt::Key_Alt;modifiers.setFlag(Qt::AltModifier,b!=0);break;
            default:
                if(a<32 || a>=0xff00)return;
                text=QString(QChar(ushort(a)));
                key=text[0].toUpper().unicode();
            }
            QKeyEvent e(b?QEvent::KeyPress:QEvent::KeyRelease,key,modifiers,text);
            QCoreApplication::sendEvent(window,&e);
        }
    }

    void receive(){
        char buf[1536];
        auto n=::read(fd,buf,sizeof buf);
        if(n<0 && (errno==EINTR||errno==EAGAIN))return;
        if(n<=0){QCoreApplication::quit();return;}
        incoming.append(buf,n);
        while(incoming.size()>=12){
            quint32 msg[3];
            memcpy(msg,incoming.constData(),12);
            incoming.remove(0,12);
            input(msg[0],msg[1],msg[2]);
        }
    }
    bool sendBytes(const char *p,qsizetype n){
        while(n){
            auto r=::send(fd,p,n,MSG_NOSIGNAL);
            if(r<0 && errno==EINTR)continue;
            if(r<=0)return false;
            p+=r;n-=r;
        }
        return true;
    }
    void paint(){
        control->polishItems();
        auto previous=std::move(target);
        target=std::make_unique<KilnPaintDevice>(1280,800);
        window->setRenderTarget(QQuickRenderTarget::fromPaintDevice(target.get()));
        control->sync();
        control->render();
        QByteArray bytes=target->commands();
        if(bytes.size()<=2)return;
        if(first){qInfo()<<"Kiln Qt menu ready"<<bytes.size();first=false;}
        if(fd<0){
            QFile out("/tmp/kiln-menu.json");
            if(out.open(QIODevice::WriteOnly))out.write(bytes);
            return;
        }
        quint32 n=bytes.size();
        if(n>8*1024*1024||!sendBytes(reinterpret_cast<char*>(&n),4)||!sendBytes(bytes.constData(),n))
            QCoreApplication::quit();
    }
public:
    BrowserMenu(QQuickWindow *w,QQuickRenderControl *c):QObject(w),window(w),control(c){
        if(!qEnvironmentVariableIsSet("KILN_CACHE_BUILD")){
            fd=::socket(AF_VSOCK,SOCK_STREAM|SOCK_CLOEXEC,0);
            sockaddr_vm addr{};
            addr.svm_family=AF_VSOCK;addr.svm_cid=VMADDR_CID_HOST;addr.svm_port=4296;
            if(fd<0 || ::connect(fd,reinterpret_cast<sockaddr*>(&addr),sizeof addr))
                qFatal("Kiln menu connection failed");
            auto notifier=new QSocketNotifier(fd,QSocketNotifier::Read,this);
            connect(notifier,&QSocketNotifier::activated,this,[this]{receive();});
        }
        refresh.setSingleShot(true);
        connect(&refresh,&QTimer::timeout,this,[this]{paint();});
        auto dirty=[this]{if(!refresh.isActive())refresh.start(16);};
        connect(c,&QQuickRenderControl::renderRequested,this,dirty);
        connect(c,&QQuickRenderControl::sceneChanged,this,dirty);
        QFocusEvent focus(QEvent::FocusIn,Qt::ActiveWindowFocusReason);
        QCoreApplication::sendEvent(window,&focus);
        refresh.start(0);
    }
    ~BrowserMenu(){if(fd>=0)::close(fd);}
};
