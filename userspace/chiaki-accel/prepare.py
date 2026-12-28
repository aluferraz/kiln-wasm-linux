"""Build-tree overlay for the pinned Qt window. Keep the original checkout intact."""
from pathlib import Path
import re

root = Path('build/chiaki')
src = (root/'src/gui/src/qmlmainwindow.cpp').read_text()
def inject(anchor, body):
    global src
    if src.count(anchor) != 1:
        raise ValueError(anchor)
    src = src.replace(anchor, body + '\n' + anchor)

inject('class RenderControl : public QQuickRenderControl', '#include "/ext/menu.inc"')
inject('    bypass_frame_queue = settings->GetDirectFrameMapping();', '''
    if(useMenu()){
        render_backend=RenderBackend::OpenGL;
        render_thread=QThread::currentThread();
        owns_render_thread=false;
        QQuickWindow::setGraphicsApi(QSGRendererInterface::Software);
        quick_render=new RenderControl(this);
        quick_window=new QQuickWindow(quick_render);
        quick_window->setColor(QColor("#1d1d20"));
        resize(1280,800);
        quick_window->resize(1280,800);
        qml_engine=new QQmlEngine(this);
        qml_engine->addImageProvider(QStringLiteral("svg"),new QmlSvgProvider);
        connect(qml_engine,&QQmlEngine::quit,qGuiApp,&QCoreApplication::quit);
        backend=new QmlBackend(settings,this);
        connect(backend,&QmlBackend::sessionChanged,this,[this,exit_app_on_stream_exit](StreamSession *s){
            session=s;
            stream_session_active.storeRelease(s?1:0);
            grab_input=0;
            if(s && exit_app_on_stream_exit)
                connect(s,&StreamSession::SessionQuit,qGuiApp,&QCoreApplication::quit);
        });
        return;
    }''')
# This build has neither Steam integration nor a PSN web view. Leave the
# account settings accessible without presenting the onboarding modal.
inject('    quick_item = qobject_cast<QQuickItem*>(component.createWithInitialProperties(props));', '''
    if(useMenu()){
        props.insert(QStringLiteral("width"),1280);
        props.insert(QStringLiteral("height"),800);
        props.insert(QStringLiteral("initialAsk"),true);
    }''')
inject('    auto screen_size = QGuiApplication::primaryScreen()->availableSize();','''
    if(useMenu()){
        quick_item->setSize(QSizeF(1280,800));
        new BrowserMenu(quick_window,quick_render);
        return;
    }''')
for name,code in {
    '~QmlMainWindow': 'quick_render->invalidate(); delete quick_item; delete quick_window; delete quick_render; delete qml_engine; return;',
    'event':'return QWindow::event(event);',
    'updateSwapchain':'return;',
    'update':'return;',
    'scheduleUpdate':'return;',
    'resetPlaceboQueue':'return;',
    'presentStartupWarmupFrame':'return;',
    'render':'return;',
}.items():
    src,n=re.subn(r'(QmlMainWindow::'+name+r'\([^\n]*\)\n\{)',lambda m:m[1]+'\n    if(useMenu()){ '+code+' }',src)
    if not n: raise ValueError(name)
(root/'kiln-window.cpp').write_text(src)

# Avoid queueing intermediate frames of animated navigation on slow guests.
qml=(root/'src/gui/src/qml/Main.qml').read_text()
qml,n=re.subn(r'(?m)^(\s*stack\.push\(.+?)\)(;?)$',r'\1, StackView.Immediate)\2',qml)
qml=qml.replace('stack.pop();','stack.pop(StackView.Immediate);')
qml=qml.replace('stack.pop(stack.get(0));','stack.pop(stack.get(0), StackView.Immediate);')
if n<5: raise ValueError("missing navigation calls")
(root/'kiln-main.qml').write_text(qml)
