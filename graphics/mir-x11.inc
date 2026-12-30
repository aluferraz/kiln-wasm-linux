// One fixed-size EGL X window and one shared WebGL state per Mir server.
// The surface's XID remains the input target. Pixel delivery goes directly
// to the browser at eglSwapBuffers, never through XGetImage.
enum { MIR_WIDTH=360, MIR_HEIGHT=720, MIR_HANDLES=32 };
static pthread_mutex_t egl_lock=PTHREAD_MUTEX_INITIALIZER;
static LOCAL EGLContext bound;
static unsigned contexts;
static struct { unsigned version; EGLConfig config; int busy; } handles[MIR_HANDLES];
static unsigned display_refs;
static int valid(EGLContext value){
  uintptr_t key=(uintptr_t)value;
  return key && key<=MIR_HANDLES && (contexts&(1u<<(key-1)));
}
static EGLBoolean barrier(void){
  GUARD(stream_lock);
  return drain()?EGL_TRUE:fail(EGL_CONTEXT_LOST);
}
static EGLBoolean start_peer(void){
  if(fd>=0)return EGL_TRUE;
#ifdef KILN_GL_TEST
  const int domain=AF_UNIX;
  struct sockaddr_un address={.sun_family=AF_UNIX,.sun_path="/tmp/testgl"};
#else
  const int domain=AF_VSOCK;
  struct { uint16_t family,reserved;uint32_t port,cid,pad; } address={AF_VSOCK,0,4281,2,0};
#endif
  fd=socket(domain,SOCK_STREAM|SOCK_CLOEXEC,0);
  if(fd>=0 && !connect(fd,(struct sockaddr *)&address,sizeof address) &&
     call(M_initialize,ARGS(MIR_WIDTH,MIR_HEIGHT,0,3),NULL,0))return EGL_TRUE;
  if(fd>=0)close(fd);
  fd=-1;
  return fail(EGL_BAD_ACCESS);
}
EGLDisplay eglGetDisplay(EGLNativeDisplayType native){return DISPLAY;}
EGLDisplay eglGetPlatformDisplayEXT(EGLenum platform, void *native, const EGLint *attrs){
  if(platform!=EGL_PLATFORM_X11_EXT && platform!=EGL_PLATFORM_SURFACELESS_MESA){
    fail(EGL_BAD_PARAMETER);
    return EGL_NO_DISPLAY;
  }
  if(attrs && *attrs!=EGL_NONE){
    fail(EGL_BAD_ATTRIBUTE);
    return EGL_NO_DISPLAY;
  }
  return DISPLAY;
}
EGLBoolean eglInitialize(EGLDisplay d,EGLint *major,EGLint *minor){
  GUARD(egl_lock);
  if(d!=DISPLAY)return fail(EGL_BAD_DISPLAY);
  initialized=1;
  display_refs++;
  width=MIR_WIDTH;
  height=MIR_HEIGHT;
  if(major)*major=1;
  if(minor)*minor=4;
  return EGL_TRUE;
}
const char *eglQueryString(EGLDisplay d,EGLint key){
  if(d==EGL_NO_DISPLAY && key==EGL_EXTENSIONS)
    return "EGL_EXT_client_extensions EGL_EXT_platform_base EGL_MESA_platform_surfaceless EGL_EXT_platform_x11";
  if(d!=DISPLAY || !initialized){
    fail(EGL_NOT_INITIALIZED);
    return NULL;
  }
  switch(key){
    case EGL_VENDOR:return "Kiln";
    case EGL_VERSION:return "1.4 Kiln Mir X11 subset";
    case EGL_EXTENSIONS:return "EGL_KHR_create_context EGL_KHR_surfaceless_context EGL_KHR_no_config_context";
    case EGL_CLIENT_APIS:return "OpenGL_ES";
    default:fail(EGL_BAD_PARAMETER);return NULL;
  }
}
EGLBoolean eglBindAPI(EGLenum value){
  if(value!=EGL_OPENGL_ES_API)return fail(EGL_BAD_PARAMETER);
  api=value;
  return EGL_TRUE;
}
EGLenum eglQueryAPI(void){return api;}
EGLBoolean eglGetConfigAttrib(EGLDisplay d,EGLConfig c,EGLint key,EGLint *v){
  if(d!=DISPLAY || !initialized)return fail(EGL_NOT_INITIALIZED);
  if(c!=CONFIG)return fail(EGL_BAD_CONFIG);
  if(!v)return fail(EGL_BAD_PARAMETER);
  switch(key){
    case EGL_CONFIG_ID:case EGL_MAX_SWAP_INTERVAL:*v=1;break;
    case EGL_RED_SIZE:case EGL_GREEN_SIZE:case EGL_BLUE_SIZE:
    case EGL_ALPHA_SIZE:case EGL_STENCIL_SIZE:*v=8;break;
    case EGL_BUFFER_SIZE:*v=32;break;
    case EGL_DEPTH_SIZE:*v=24;break;
    case EGL_CONFIG_CAVEAT:case EGL_NATIVE_VISUAL_TYPE:case EGL_TRANSPARENT_TYPE:*v=EGL_NONE;break;
    case EGL_MIN_SWAP_INTERVAL:case EGL_SAMPLE_BUFFERS:case EGL_SAMPLES:
    case EGL_LEVEL:case EGL_NATIVE_VISUAL_ID:case EGL_NATIVE_RENDERABLE:
    case EGL_BIND_TO_TEXTURE_RGBA:case EGL_BIND_TO_TEXTURE_RGB:
    case EGL_LUMINANCE_SIZE:case EGL_ALPHA_MASK_SIZE:*v=0;break;
    case EGL_SURFACE_TYPE:*v=EGL_WINDOW_BIT;break;
    case EGL_CONFORMANT:case EGL_RENDERABLE_TYPE:*v=EGL_OPENGL_ES2_BIT|EGL_OPENGL_ES3_BIT;break;
    case EGL_COLOR_BUFFER_TYPE:*v=EGL_RGB_BUFFER;break;
    default:TRACE("Mir EGL unknown config attribute %x\n",key);return fail(EGL_BAD_ATTRIBUTE);
  }
  return EGL_TRUE;
}
EGLBoolean eglChooseConfig(EGLDisplay d,const EGLint *a,EGLConfig *out,EGLint n,EGLint *count){
  if(d!=DISPLAY || !initialized)return fail(EGL_NOT_INITIALIZED);
  if(!count || n<0)return fail(EGL_BAD_PARAMETER);
  *count=0;
  for(;a && *a!=EGL_NONE;a+=2){
    int got;
    if(a[1]==EGL_DONT_CARE)continue;
    if(!eglGetConfigAttrib(d,CONFIG,*a,&got))return EGL_FALSE;
    if(*a==EGL_RENDERABLE_TYPE || *a==EGL_SURFACE_TYPE || *a==EGL_CONFORMANT){
      if((a[1]&got)!=a[1])return EGL_TRUE;
    }else if(a[1]>got)return EGL_TRUE;
  }
  if(!out || n>0){*count=1;if(out)*out=CONFIG;}
  return EGL_TRUE;
}
EGLBoolean eglGetConfigs(EGLDisplay d,EGLConfig *out,EGLint n,EGLint *count){
  return eglChooseConfig(d,NULL,out,n,count);
}
EGLSurface eglCreatePbufferSurface(EGLDisplay d,EGLConfig c,const EGLint *a){
  fail(EGL_BAD_MATCH);
  return EGL_NO_SURFACE;
}
EGLSurface eglCreateWindowSurface(EGLDisplay d,EGLConfig c,EGLNativeWindowType native,const EGLint *a){
  GUARD(egl_lock);
  if(d!=DISPLAY || !initialized)fail(EGL_NOT_INITIALIZED);
  else if(c!=CONFIG)fail(EGL_BAD_CONFIG);
  else if(!native || (uintptr_t)native>UINT32_MAX)fail(EGL_BAD_NATIVE_WINDOW);
  else if(surface)fail(EGL_BAD_ALLOC);
  else if(attr(a,EGL_RENDER_BUFFER,EGL_BACK_BUFFER)!=EGL_BACK_BUFFER)fail(EGL_BAD_MATCH);
  else{
    TRACE("Mir EGL window %u\n",(unsigned)(uintptr_t)native);
    surface=1;
    return SURFACE;
  }
  return EGL_NO_SURFACE;
}
EGLBoolean eglQuerySurface(EGLDisplay d,EGLSurface s,EGLint key,EGLint *v){
  if(d!=DISPLAY || s!=SURFACE || !surface)return fail(EGL_BAD_SURFACE);
  if(!v)return fail(EGL_BAD_PARAMETER);
  switch(key){
    case EGL_WIDTH:*v=width;break;
    case EGL_HEIGHT:*v=height;break;
    case EGL_CONFIG_ID:*v=1;break;
    case EGL_SWAP_BEHAVIOR:*v=EGL_BUFFER_DESTROYED;break;
    case EGL_RENDER_BUFFER:*v=EGL_BACK_BUFFER;break;
    default:return fail(EGL_BAD_ATTRIBUTE);
  }
  return EGL_TRUE;
}
EGLContext eglCreateContext(EGLDisplay d,EGLConfig c,EGLContext share,const EGLint *a){
  GUARD(egl_lock);
  unsigned version=attr(a,EGL_CONTEXT_CLIENT_VERSION,2);
  if(d!=DISPLAY || !initialized)fail(EGL_NOT_INITIALIZED);
  else if(c && c!=CONFIG)fail(EGL_BAD_CONFIG);
  else if(share && !valid(share))fail(EGL_BAD_CONTEXT);
  else if(version<2 || version>3 || attr(a,EGL_CONTEXT_MINOR_VERSION_KHR,0))fail(EGL_BAD_MATCH);
  else if(contexts==UINT32_MAX)fail(EGL_BAD_ALLOC);
  else{
    unsigned i=__builtin_ctz(~contexts);
    contexts|=1u<<i;
    handles[i].version=version;
    handles[i].config=c;
    handles[i].busy=0;
    return (EGLContext)(uintptr_t)(i+1);
  }
  return EGL_NO_CONTEXT;
}
EGLBoolean eglQueryContext(EGLDisplay d,EGLContext ctx,EGLint key,EGLint *v){
  GUARD(egl_lock);
  if(d!=DISPLAY || !initialized)return fail(EGL_NOT_INITIALIZED);
  if(!valid(ctx))return fail(EGL_BAD_CONTEXT);
  if(!v)return fail(EGL_BAD_PARAMETER);
  unsigned i=(uintptr_t)ctx-1;
  switch(key){
    case EGL_CONFIG_ID:*v=handles[i].config?1:0;break;
    case EGL_CONTEXT_CLIENT_TYPE:*v=EGL_OPENGL_ES_API;break;
    case EGL_CONTEXT_CLIENT_VERSION:*v=handles[i].version;break;
    case EGL_RENDER_BUFFER:*v=bound==ctx&&!surfaceless?EGL_BACK_BUFFER:EGL_NONE;break;
    default:return fail(EGL_BAD_ATTRIBUTE);
  }
  return EGL_TRUE;
}
static void unbind(void){
  if(valid(bound))handles[(uintptr_t)bound-1].busy=0;
  bound=NULL;
  current=0;
  surfaceless=0;
}
EGLBoolean eglMakeCurrent(EGLDisplay d,EGLSurface draw,EGLSurface read,EGLContext ctx){
  GUARD(egl_lock);
  if(d!=DISPLAY || !initialized)return fail(EGL_NOT_INITIALIZED);
  if(draw!=read || (draw && (!surface || draw!=SURFACE)))return fail(EGL_BAD_SURFACE);
  if(ctx && !valid(ctx))return fail(EGL_BAD_CONTEXT);
  if(!ctx && draw)return fail(EGL_BAD_MATCH);
  if(ctx && bound!=ctx && handles[(uintptr_t)ctx-1].busy)return fail(EGL_BAD_ACCESS);
  if(!barrier())return EGL_FALSE;
  unbind();
  if(!ctx)return EGL_TRUE;
  current=1;
  if(!start_peer()){current=0;return EGL_FALSE;}
  bound=ctx;
  handles[(uintptr_t)ctx-1].busy=1;
  surfaceless=!draw;
  return EGL_TRUE;
}
EGLContext eglGetCurrentContext(void){return bound;}
EGLDisplay eglGetCurrentDisplay(void){return current?DISPLAY:EGL_NO_DISPLAY;}
EGLSurface eglGetCurrentSurface(EGLint which){return current&&!surfaceless?SURFACE:EGL_NO_SURFACE;}
EGLBoolean eglSwapInterval(EGLDisplay d,EGLint interval){
  if(d!=DISPLAY || !current)return fail(EGL_BAD_DISPLAY);
  return surfaceless?fail(EGL_BAD_SURFACE):EGL_TRUE;
}
EGLBoolean eglSwapBuffers(EGLDisplay d,EGLSurface s){
  if(!current || surfaceless || d!=DISPLAY || s!=SURFACE || !surface)return fail(EGL_BAD_SURFACE);
  return call(M_swap,ARGS(),NULL,0)?EGL_TRUE:fail(EGL_CONTEXT_LOST);
}
EGLBoolean eglDestroyContext(EGLDisplay d,EGLContext ctx){
  GUARD(egl_lock);
  if(d!=DISPLAY || !initialized)return fail(EGL_NOT_INITIALIZED);
  if(!valid(ctx))return fail(EGL_BAD_CONTEXT);
  unsigned i=(uintptr_t)ctx-1;
  if(bound==ctx){barrier();unbind();}
  if(handles[i].busy)return fail(EGL_BAD_ACCESS);
  contexts&=~(1u<<i);
  return EGL_TRUE;
}
EGLBoolean eglDestroySurface(EGLDisplay d,EGLSurface s){
  GUARD(egl_lock);
  if(d!=DISPLAY || !surface || s!=SURFACE)return fail(EGL_BAD_SURFACE);
  if(!barrier())return EGL_FALSE;
  if(current && !surfaceless)unbind();
  surface=0;
  return EGL_TRUE;
}
EGLBoolean eglTerminate(EGLDisplay d){
  GUARD(egl_lock);
  if(d!=DISPLAY)return fail(EGL_BAD_DISPLAY);
  if(!display_refs || --display_refs)return EGL_TRUE;
  barrier();
  unbind();
  if(fd>=0)close(fd);
  fd=-1;
  initialized=contexts=surface=0;
  return EGL_TRUE;
}
EGLBoolean eglReleaseThread(void){
  GUARD(egl_lock);
  EGLBoolean ok=barrier();
  unbind();
  return ok;
}
