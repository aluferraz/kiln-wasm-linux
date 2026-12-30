// Linux client for the browser's WebGL 2 context. One current context and
// pbuffer per process. All wire words are little endian on wasm32 and AArch64.
#define EGL_NO_PLATFORM_SPECIFIC_TYPES
#include "protocol.h"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#if defined(KILN_MIR_X11) || defined(KILN_MIR_APP)
#define KILN_QT5
#endif
#ifdef KILN_MIR_X11
#include <pthread.h>
#include <stdio.h>
#include <sys/un.h>
#define LOCAL _Thread_local
static pthread_mutex_t stream_lock=PTHREAD_MUTEX_INITIALIZER;
static void unlock(pthread_mutex_t **m){pthread_mutex_unlock(*m);}
#define GUARD(lock) pthread_mutex_t *guard __attribute__((cleanup(unlock))) = &(lock); pthread_mutex_lock(guard)
#define TRACE(...) do {if (getenv("KILN_MIR_TRACE")) fprintf(stderr, __VA_ARGS__);} while (0)
#else
#define LOCAL
#endif

#define LIMIT (8u * 1024 * 1024)
#define ARGS(...) ((uint32_t[10]){__VA_ARGS__})
static int fd = -1, surface, initialized;
static LOCAL int current;
#ifndef KILN_MIR_X11
static int no_config, context;
static EGLenum client_api;
#endif
static LOCAL int surfaceless;
static LOCAL GLenum error;
static LOCAL EGLint last = EGL_SUCCESS, api = EGL_OPENGL_ES_API;
static EGLint width, height;
static LOCAL int pack = 4, unpack = 4;
static uint32_t bits(float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return u;
}

static int transfer(void *buf, size_t n, int sending) {
  uint8_t *p = buf;
  while (n) {
    ssize_t count = sending ? send(fd, p, n, MSG_NOSIGNAL) : read(fd, p, n);
    if (count < 0 && errno == EINTR)
      continue;
    if (count <= 0)
      return 0;
    n -= count;
    p += count;
  }
  return 1;
}
// Pipeline fixed-size GL state changes on the virtual monitor. The stream
// stays compatible with a host that acknowledges each command separately.
// Any operation with a result or payload, and every flush, is a barrier.
enum { PIPE_DEPTH = 16 };
static uint32_t queued[PIPE_DEPTH][12];
static unsigned pending;
static int pipeline_state(uint32_t method) {
  switch (method) {
    case M_activeTexture: case M_bindBuffer: case M_bindFramebuffer:
    case M_bindTexture: case M_bindVertexArray: case M_blendFunc:
    case M_blendFuncSeparate: case M_clearColor: case M_clear:
    case M_colorMask: case M_depthMask: case M_disable: case M_enable:
    case M_enableVertexAttribArray: case M_disableVertexAttribArray:
    case M_vertexAttribPointer: case M_scissor: case M_viewport:
    case M_useProgram: case M_uniform1i: case M_uniform1f:
    case M_drawArrays: case M_drawElements:
      return 1;
    default:
      return 0;
  }
}
static int drain(void) {
  unsigned count = pending;
  if (!count) return 1;
  pending = 0;
  uint32_t replies[PIPE_DEPTH][2];
  if (transfer(queued, count * sizeof queued[0], 1) &&
      transfer(replies, count * sizeof replies[0], 0)) {
    for (unsigned i = 0; i < count; ++i)
      if (replies[i][1]) goto lost;
    return 1;
  }
lost:
  close(fd);
  fd = -1;
  error = GL_INVALID_OPERATION;
  return 0;
}
static uint32_t rpc(uint32_t method, const uint32_t *args, const void *data, size_t n, void *output,
                    size_t cap, size_t *received) {
#ifdef KILN_MIR_X11
  GUARD(stream_lock);
#endif
  if (received)
    *received = 0;
  if (fd < 0 || !current) {
    error = GL_INVALID_OPERATION;
    return 0;
  }
  if (n > LIMIT || (n && !data)) {
    error = GL_INVALID_VALUE;
    return 0;
  }
  uint32_t request[12] = {n, method}, reply[2];
  memcpy(request + 2, args, 40);
  if ((surfaceless || surface) && !n && !output && !received && pipeline_state(method)) {
    memcpy(queued[pending++], request, sizeof request);
    if (pending == PIPE_DEPTH) drain();
    return 0;
  }
  if (!drain()) return 0;
  if (!transfer(request, sizeof request, 1) || !transfer((void *)data, n, 1) ||
      !transfer(reply, sizeof reply, 0) || reply[1] > LIMIT)
    goto lost;
  size_t take = reply[1] > cap ? cap : reply[1];
  if (!transfer(output, take, 0))
    goto lost;
  for (size_t left = reply[1] - take; left;) {
    char scratch[512];
    size_t chunk = left > sizeof scratch ? sizeof scratch : left;
    if (!transfer(scratch, chunk, 0))
      goto lost;
    left -= chunk;
  }
  if (received)
    *received = take;
  return reply[0];
lost:
  close(fd);
  fd = -1;
  error = GL_INVALID_OPERATION;
  return 0;
}
static uint32_t call(uint32_t op, const uint32_t *a, const void *data, size_t n) {
  return rpc(op, a, data, n, NULL, 0, NULL);
}
static void generate(GLsizei n, GLuint *o, uint32_t op) {
  if (n < 0)
    error = GL_INVALID_VALUE;
  for (int i = 0; i < n; i++)
    o[i] = call(op, ARGS(), NULL, 0);
}
static void remove_names(GLsizei n, const GLuint *o, uint32_t op) {
  if (n < 0)
    error = GL_INVALID_VALUE;
  for (int i = 0; i < n; i++)
    if (o[i])
      call(op, ARGS(o[i]), NULL, 0);
}
#ifdef KILN_QT5
// Never truncate an AArch64 client-side array pointer into a WebGL offset.
#ifdef KILN_MIR_APP
#define glBindTexture kiln_bind_texture
#define glDeleteTextures kiln_delete_textures
#define glActiveTexture kiln_active_texture
#endif
#define glVertexAttribPointer kiln_attrib_offset
#define glDrawElements kiln_index_offset
#define glDrawArrays kiln_draw_arrays
#define glBindBuffer kiln_bind_buffer
#define glEnableVertexAttribArray kiln_enable_attrib
#define glDisableVertexAttribArray kiln_disable_attrib
#define glTexParameteri kiln_texture_param
#endif
#include "stubs.h"
#ifdef KILN_QT5
#ifdef KILN_MIR_APP
#undef glBindTexture
#undef glDeleteTextures
#undef glActiveTexture
#endif
#undef glVertexAttribPointer
#undef glDrawElements
#undef glDrawArrays
#undef glBindBuffer
#undef glEnableVertexAttribArray
#undef glDisableVertexAttribArray
#undef glTexParameteri
#include "mir-gles.inc"
#endif
GLenum glGetError(void) {
  if (error) {
    GLenum e = error;
    error = 0;
    return e;
  }
  return call(M_getError, ARGS(), NULL, 0);
}
void glBufferData(GLenum target, GLsizeiptr size, const void *p, GLenum usage) {
  if ((size_t)size > LIMIT) {
    error = GL_INVALID_VALUE;
    return;
  }
  call(M_bufferData, ARGS(target, size, usage), p, p ? size : 0);
}
void glBufferSubData(GLenum target, GLintptr offset, GLsizeiptr size, const void *p) {
  call(M_bufferSubData, ARGS(target, offset), p, size);
}
void glShaderSource(GLuint shader, GLsizei count, const GLchar *const *s, const GLint *len) {
  if (count < 0) {
    error = GL_INVALID_VALUE;
    return;
  }
  size_t n = 0;
  for (int i = 0; i < count; i++) {
    size_t k = len && len[i] >= 0 ? (size_t)len[i] : strlen(s[i]);
    if (k > LIMIT - n) {
      error = GL_INVALID_VALUE;
      return;
    }
    n += k;
  }
  char *text = malloc(n + 1);
  if (!text) {
    error = GL_OUT_OF_MEMORY;
    return;
  }
  n = 0;
  for (int i = 0; i < count; i++) {
    size_t k = len && len[i] >= 0 ? (size_t)len[i] : strlen(s[i]);
    memcpy(text + n, s[i], k);
    n += k;
  }
  call(M_shaderSource, ARGS(shader), text, n);
  free(text);
}
static void get_text(int op, GLuint id, GLsizei cap, GLsizei *len, char *p) {
  size_t n;
  rpc(op, ARGS(id), NULL, 0, p, cap > 0 ? cap - 1 : 0, &n);
  if (len)
    *len = n;
  if (cap > 0)
    p[n] = 0;
}
void glGetShaderInfoLog(GLuint id, GLsizei cap, GLsizei *n, char *p) {
  get_text(M_getShaderInfoLog, id, cap, n, p);
}
void glGetProgramInfoLog(GLuint id, GLsizei cap, GLsizei *n, char *p) {
  get_text(M_getProgramInfoLog, id, cap, n, p);
}
void glGetShaderSource(GLuint id, GLsizei cap, GLsizei *n, char *p) {
  get_text(M_getShaderSource, id, cap, n, p);
}
const GLubyte *glGetString(GLenum name) {
#ifdef KILN_QT5
  if(name==GL_EXTENSIONS && current)return (const GLubyte *)"GL_OES_packed_depth_stencil";
#endif
  static char strings[5][512];
  int i = name == GL_SHADING_LANGUAGE_VERSION ? 4 : (int)(name - GL_VENDOR);
  if (i < 0 || i >= 5) {
    error = GL_INVALID_ENUM;
    return NULL;
  }
  if (!current || !strings[i][0])get_text(M_getString, name, 512, NULL, strings[i]);
  return (const GLubyte *)strings[i];
}
static size_t query(int op, const uint32_t *a, void *out) {
  size_t n;
  uint32_t x = rpc(op, a, NULL, 0, out, 16 * 4, &n);
  if (!n) {
    memcpy(out, &x, 4);
    return 1;
  }
  return n / 4;
}
void glGetIntegerv(GLenum p, GLint *v) {
#ifdef KILN_QT5
  // WebGL has no program-binary import/export. Qt probes the number
  // before deciding whether to use its persistent shader cache.
  if (p==GL_NUM_PROGRAM_BINARY_FORMATS){*v=0;return;}
#endif
  if(p==GL_NUM_EXTENSIONS){*v=0;return;}
  query(M_getParameter, ARGS(p), v);
}
void glGetFloatv(GLenum p, GLfloat *v) { query(M_getFloat, ARGS(p), v); }
void glGetBooleanv(GLenum p, GLboolean *v) {
  int t[16];
  size_t n = query(M_getParameter, ARGS(p), t);
  for (size_t i = 0; i < n; i++)
    v[i] = !!t[i];
}
void glGetShaderiv(GLuint id, GLenum p, GLint *v) { query(M_getShaderParameter, ARGS(id, p), v); }
void glGetProgramiv(GLuint id, GLenum p, GLint *v) { query(M_getProgramParameter, ARGS(id, p), v); }
void glGetBufferParameteriv(GLenum t, GLenum p, GLint *v) {
  query(M_getBufferParameter, ARGS(t, p), v);
}
void glGetFramebufferAttachmentParameteriv(GLenum t, GLenum a, GLenum p, GLint *v) {
  query(M_getFramebufferAttachmentParameter, ARGS(t, a, p), v);
}
void glGetRenderbufferParameteriv(GLenum t, GLenum p, GLint *v) {
  query(M_getRenderbufferParameter, ARGS(t, p), v);
}
void glGetTexParameteriv(GLenum t, GLenum p, GLint *v) { query(M_getTexParameter, ARGS(t, p), v); }
void glGetTexParameterfv(GLenum t, GLenum p, GLfloat *v) { query(M_getTexFloat, ARGS(t, p), v); }
void glGetUniformiv(GLuint id, GLint p, GLint *v) { query(M_getUniform, ARGS(id, p), v); }
void glGetUniformfv(GLuint id, GLint p, GLfloat *v) { query(M_getUniformFloat, ARGS(id, p), v); }
void glGetVertexAttribiv(GLuint id, GLenum p, GLint *v) {
  query(M_getVertexAttrib, ARGS(id, p), v);
}
void glGetVertexAttribfv(GLuint id, GLenum p, GLfloat *v) {
  query(M_getVertexAttribFloat, ARGS(id, p), v);
}
void glGetVertexAttribPointerv(GLuint i, GLenum p, void **v) {
  *v = (void *)(uintptr_t)call(M_getVertexAttribOffset, ARGS(i, p), NULL, 0);
}
void glGetShaderPrecisionFormat(GLenum kind, GLenum fmt, GLint *range, GLint *precision) {
  GLint vals[3] = {0};
  rpc(M_getShaderPrecisionFormat, ARGS(kind, fmt), NULL, 0, vals, sizeof vals, NULL);
  range[0] = vals[0];
  range[1] = vals[1];
  *precision = vals[2];
}
void glGetAttachedShaders(GLuint id, GLsizei cap, GLsizei *count, GLuint *shaders) {
  size_t n;
  rpc(M_getAttachedShaders, ARGS(id), NULL, 0, shaders, cap > 0 ? (size_t)cap * 4 : 0, &n);
  if (count)
    *count = n / 4;
}
static void active(int op, GLuint id, GLuint i, GLsizei cap, GLsizei *length, GLint *size,
                   GLenum *type, char *name) {
  uint32_t data[1026];
  size_t n;
  rpc(op, ARGS(id, i), NULL, 0, data, sizeof data, &n);
  if (n < 8)
    return;
  *size = data[0];
  *type = data[1];
  n -= 8;
  if (cap > 0) {
    if (n >= (size_t)cap)
      n = cap - 1;
    memcpy(name, data + 2, n);
    name[n] = 0;
  } else
    n = 0;
  if (length)
    *length = n;
}
void glGetActiveAttrib(GLuint id, GLuint i, GLsizei cap, GLsizei *n, GLint *s, GLenum *t, char *p) {
  active(M_getActiveAttrib, id, i, cap, n, s, t, p);
}
void glGetActiveUniform(GLuint id, GLuint i, GLsizei cap, GLsizei *n, GLint *s, GLenum *t,
                        char *p) {
  active(M_getActiveUniform, id, i, cap, n, s, t, p);
}
void glPixelStorei(GLenum p, GLint value) {
  if (p != GL_PACK_ALIGNMENT && p != GL_UNPACK_ALIGNMENT) {
    error = GL_INVALID_ENUM;
    return;
  }
  if (value != 1 && value != 2 && value != 4 && value != 8) {
    error = GL_INVALID_VALUE;
    return;
  }
  if (p == GL_PACK_ALIGNMENT)
    pack = value;
  else
    unpack = value;
  call(M_pixelStorei, ARGS(p, value), NULL, 0);
}
static size_t image_size(int w, int h, GLenum format, GLenum type, int align) {
#ifdef KILN_MIR_X11
  // QtMir provides wl_shm windows in BGRA byte order. Preserve those
  // bytes on the wire so the browser can swizzle outside the ARM64 guest.
  if(format==0x80e1)format=GL_RGBA;
#endif
  int channels = format == GL_RGBA                                                  ? 4
                 : format == GL_RGB                                                 ? 3
                 : format == GL_RG || format == GL_LUMINANCE_ALPHA                  ? 2
                 : format == GL_RED || format == GL_ALPHA || format == GL_LUMINANCE ? 1
                                                                                    : 0;
  if (w < 0 || h < 0 || w > 4096 || h > 4096 || !channels || type != GL_UNSIGNED_BYTE) {
#ifdef KILN_MIR_X11
    TRACE("Mir EGL: unsupported image %d x %d format %x type %x\n",w,h,format,type);
#endif
    error = GL_INVALID_VALUE;
    return LIMIT + 1;
  }
  size_t row = w * channels;
  return h ? ((row + align - 1) & ~(align - 1)) * (h - 1) + row : 0;
}
void glTexImage2D(GLenum t, GLint level, GLint internal, GLsizei w, GLsizei h, GLint border,
                  GLenum fmt, GLenum type, const void *p) {
  size_t size = p ? image_size(w, h, fmt, type, unpack) : 0;
#ifdef KILN_MIR_APP
  if(mir_upload(M_texImage2D,ARGS(t,level,internal,w,h,border,fmt,type),p,size))return;
#endif
  call(M_texImage2D, ARGS(t, level, internal, w, h, border, fmt, type), p,size);
}
void glTexSubImage2D(GLenum t, GLint level, GLint x, GLint y, GLsizei w, GLsizei h, GLenum fmt,
                     GLenum type, const void *p) {
  size_t size = image_size(w, h, fmt, type, unpack);
#ifdef KILN_MIR_APP
  if(mir_upload(M_texSubImage2D,ARGS(t,level,x,y,w,h,fmt,type),p,size))return;
#endif
  call(M_texSubImage2D, ARGS(t, level, x, y, w, h, fmt, type), p,size);
}
void glReadPixels(GLint x, GLint y, GLsizei w, GLsizei h, GLenum fmt, GLenum type, void *p) {
  size_t n = image_size(w, h, fmt, type, pack);
  if (n > LIMIT) {
    error = GL_INVALID_VALUE;
    return;
  }
  rpc(M_readPixels, ARGS(x, y, w, h, fmt, type, n), NULL, 0, p, n, NULL);
}
void glTexParameteriv(GLenum t, GLenum p, const GLint *v) { glTexParameteri(t, p, *v); }
void glTexParameterfv(GLenum t, GLenum p, const GLfloat *v) { glTexParameterf(t, p, *v); }
void glReleaseShaderCompiler(void) {}
void glShaderBinary(GLsizei n, const GLuint *s, GLenum format, const void *binary, GLsizei len) {
  error = GL_INVALID_ENUM;
}
void glClearDepth(double d) { glClearDepthf(d); }
void glDepthRange(double n, double f) { glDepthRangef(n, f); }

#ifdef KILN_WAYLAND
#include "wayland.inc"
#elif defined(KILN_MIR_X11)
#include "gl-sync.inc"
#else
#define TRACE(...) ((void)0)
#endif
#define DISPLAY ((EGLDisplay) & initialized)
#define CONFIG ((EGLConfig) & api)
#define SURFACE ((EGLSurface) & surface)
#define CONTEXT ((EGLContext) & context)
static EGLBoolean fail(EGLint e) {
  TRACE("EGL fail %x\n",e);
  last = e;
  return EGL_FALSE;
}
static EGLint attr(const EGLint *list, EGLint key, EGLint fallback) {
  if (list)
    for (; list[0] != EGL_NONE; list += 2)
      if (list[0] == key)
        return list[1];
  return fallback;
}
EGLint eglGetError(void) {
  EGLint e = last;
  last = EGL_SUCCESS;
  return e;
}
#ifdef KILN_MIR_X11
#include "mir-x11.inc"
#else
EGLDisplay eglGetDisplay(EGLNativeDisplayType native) {
#ifdef KILN_WAYLAND
  wl_display=(void*)native;
#endif
  return DISPLAY;
}
EGLDisplay eglGetPlatformDisplayEXT(EGLenum platform, void *native, const EGLint *attrs) {
  TRACE("platform %x %p\n",platform,native);
#ifdef KILN_WAYLAND
  if(platform==EGL_PLATFORM_WAYLAND_KHR && native)return eglGetDisplay(native);
#endif
  if (platform != EGL_PLATFORM_SURFACELESS_MESA || native) {
    fail(EGL_BAD_PARAMETER);
    return EGL_NO_DISPLAY;
  }
  if (attrs && *attrs != EGL_NONE) {
    fail(EGL_BAD_ATTRIBUTE);
    return EGL_NO_DISPLAY;
  }
  return DISPLAY;
}
EGLBoolean eglInitialize(EGLDisplay d, EGLint *major, EGLint *minor) {
  if (d != DISPLAY)
    return fail(EGL_BAD_DISPLAY);
  initialized = 1;
  if (major)
    *major = 1;
  if (minor)
    *minor = 4;
  return EGL_TRUE;
}
const char *eglQueryString(EGLDisplay d, EGLint name) {
  if (d == EGL_NO_DISPLAY && name == EGL_EXTENSIONS)
#ifdef KILN_WAYLAND
    return "EGL_EXT_client_extensions EGL_EXT_platform_base EGL_EXT_platform_wayland EGL_KHR_platform_wayland EGL_EXT_device_query";
#else
    return "EGL_EXT_client_extensions EGL_EXT_platform_base EGL_MESA_platform_surfaceless";
#endif
  if (d != DISPLAY || !initialized) {
    fail(d != DISPLAY ? EGL_BAD_DISPLAY : EGL_NOT_INITIALIZED);
    return NULL;
  }
  switch (name) {
  case EGL_VENDOR:
    return "Kiln";
  case EGL_VERSION:
#ifdef KILN_WAYLAND
    return "1.4 Kiln Wayland subset";
#else
    return "1.4 Kiln pbuffer subset";
#endif
  case EGL_EXTENSIONS:
#ifdef KILN_WAYLAND
    return "EGL_KHR_create_context EGL_KHR_surfaceless_context EGL_KHR_no_config_context";
#else
    return "EGL_KHR_surfaceless_context EGL_KHR_no_config_context";
#endif
  case EGL_CLIENT_APIS:
#ifdef KILN_WAYLAND
    return "OpenGL_ES";
#else
    return "OpenGL_ES OpenGL";
#endif
  default:
    fail(EGL_BAD_PARAMETER);
    return NULL;
  }
}
EGLBoolean eglBindAPI(EGLenum value) {
#ifdef KILN_WAYLAND
  if(value==EGL_OPENGL_API)return fail(EGL_BAD_PARAMETER);
#endif
  if (value != EGL_OPENGL_ES_API && value != EGL_OPENGL_API)
    return fail(EGL_BAD_PARAMETER);
  api = value;
  return EGL_TRUE;
}
EGLenum eglQueryAPI(void) { return api; }
EGLBoolean eglGetConfigAttrib(EGLDisplay d, EGLConfig c, EGLint key, EGLint *v) {
  if (d != DISPLAY || !initialized)
    return fail(EGL_NOT_INITIALIZED);
  if (c != CONFIG)
    return fail(EGL_BAD_CONFIG);
  switch (key) {
  case EGL_MIN_SWAP_INTERVAL:
  case EGL_MAX_SWAP_INTERVAL:
  case EGL_CONFIG_ID:
    *v = 1;
    break;
  case EGL_RED_SIZE:
  case EGL_GREEN_SIZE:
  case EGL_BLUE_SIZE:
  case EGL_ALPHA_SIZE:
  case EGL_STENCIL_SIZE:
    *v = 8;
    break;
  case EGL_BUFFER_SIZE:
    *v = 32;
    break;
  case EGL_DEPTH_SIZE:
    *v = 24;
    break;
  case EGL_SAMPLE_BUFFERS:
  case EGL_SAMPLES:
    *v = 0;
    break;
  case EGL_MAX_PBUFFER_WIDTH:
    *v = 1920;
    break;
  case EGL_MAX_PBUFFER_HEIGHT:
    *v = 1080;
    break;
  case EGL_MAX_PBUFFER_PIXELS:
    *v = 1920 * 1080;
    break;
  case EGL_SURFACE_TYPE:
#ifdef KILN_WAYLAND
    *v=EGL_WINDOW_BIT;
#else
    *v = EGL_PBUFFER_BIT;
#endif
    break;
  case EGL_RENDERABLE_TYPE:
#ifdef KILN_WAYLAND
    *v=EGL_OPENGL_ES2_BIT|EGL_OPENGL_ES3_BIT;
    break;
  case EGL_COLOR_BUFFER_TYPE: *v=EGL_RGB_BUFFER; break;
  case EGL_NATIVE_RENDERABLE: *v=EGL_FALSE; break;
  case EGL_CONFORMANT: *v=EGL_OPENGL_ES2_BIT|EGL_OPENGL_ES3_BIT; break;
  case EGL_NATIVE_VISUAL_ID: *v=0; break;
  case EGL_CONFIG_CAVEAT: *v=EGL_NONE;
#else
    *v = EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT | EGL_OPENGL_BIT;
#endif
    break;
  default:
    return fail(EGL_BAD_ATTRIBUTE);
  }
  return EGL_TRUE;
}
EGLBoolean eglChooseConfig(EGLDisplay d, const EGLint *a, EGLConfig *out, EGLint n, EGLint *count) {
  if (d != DISPLAY || !initialized)
    return fail(EGL_NOT_INITIALIZED);
  if (!count || (out && n < 0))
    return fail(EGL_BAD_PARAMETER);
  *count = 0;
  if (a)
    for (; *a != EGL_NONE; a += 2) {
      EGLint got;
      if (a[1] == EGL_DONT_CARE)
        continue;
      if (!eglGetConfigAttrib(d, CONFIG, *a, &got))
        return EGL_FALSE;
      if (*a == EGL_RENDERABLE_TYPE || *a == EGL_SURFACE_TYPE) {
        if ((a[1] & got) != a[1])
          return EGL_TRUE;
      } else if (a[1] > got)
        return EGL_TRUE;
    }
  if (!out || n > 0) {
    *count = 1;
    if (out)
      *out = CONFIG;
  }
  return EGL_TRUE;
}
EGLBoolean eglGetConfigs(EGLDisplay d, EGLConfig *out, EGLint n, EGLint *count) {
  return eglChooseConfig(d, NULL, out, n, count);
}
EGLSurface eglCreatePbufferSurface(EGLDisplay d, EGLConfig c, const EGLint *a) {
  if (d != DISPLAY || c != CONFIG || !initialized) {
    fail(EGL_BAD_CONFIG);
    return NULL;
  }
#ifdef KILN_WAYLAND
  fail(EGL_BAD_MATCH);
  return EGL_NO_SURFACE;
#endif
  if (surface) {
    fail(EGL_BAD_ALLOC);
    return NULL;
  }
  width = attr(a, EGL_WIDTH, 1);
  height = attr(a, EGL_HEIGHT, 1);
  if (width < 1 || height < 1 || width > 1920 || height > 1080) {
    fail(EGL_BAD_ATTRIBUTE);
    return NULL;
  }
  surface = 1;
  return SURFACE;
}
EGLBoolean eglQuerySurface(EGLDisplay d, EGLSurface s, EGLint key, EGLint *v) {
  if (d != DISPLAY || s != SURFACE || !surface)
    return fail(EGL_BAD_SURFACE);
  if (key == EGL_WIDTH)
    *v = width;
  else if (key == EGL_HEIGHT)
    *v = height;
  else
    return fail(EGL_BAD_ATTRIBUTE);
  return EGL_TRUE;
}
EGLContext eglCreateContext(EGLDisplay d, EGLConfig c, EGLContext share, const EGLint *a) {
  if (d != DISPLAY || (c != CONFIG && c != EGL_NO_CONFIG_KHR) || !initialized) {
    fail(EGL_BAD_CONFIG);
    return NULL;
  }
#ifdef KILN_WAYLAND
  int requested=attr(a,EGL_CONTEXT_CLIENT_VERSION,2);
  TRACE("new context %x %d share %p\n",api,requested,share);
  uintptr_t parent=(uintptr_t)share;
  if(parent&&(parent>32||!(contexts&(1u<<(parent-1))))){fail(EGL_BAD_CONTEXT);return NULL;}
  if(api!=EGL_OPENGL_ES_API||requested<2||requested>3||attr(a,EGL_CONTEXT_MINOR_VERSION_KHR,0)>0||
     contexts==UINT32_MAX){fail(EGL_BAD_MATCH);return NULL;}
  unsigned slot=__builtin_ctz(~contexts);
  contexts|=1u<<slot;
  client_api=api;
  no_config=c==EGL_NO_CONFIG_KHR;
  context=3;
  return (EGLContext)(uintptr_t)(slot+1);
#else
  if (context || share) {
    fail(EGL_BAD_MATCH);
    return NULL;
  }
  int version = attr(a, EGL_CONTEXT_CLIENT_VERSION, 2);
  if (version != 2 && version != 3) {
    fail(EGL_BAD_ATTRIBUTE);
    return NULL;
  }
  client_api = api;
  no_config = c == EGL_NO_CONFIG_KHR;
  context = version;
  return CONTEXT;
#endif
}
EGLBoolean eglQueryContext(EGLDisplay d, EGLContext ctx, EGLint key, EGLint *out) {
  if (d != DISPLAY || !initialized) return fail(EGL_BAD_DISPLAY);
#ifdef KILN_WAYLAND
  uintptr_t id=(uintptr_t)ctx;
  if(!id||id>32||!(contexts&(1u<<(id-1))))return fail(EGL_BAD_CONTEXT);
#else
  if (ctx != CONTEXT || !context) return fail(EGL_BAD_CONTEXT);
#endif
  if (!out) return fail(EGL_BAD_PARAMETER);
  switch (key) {
    case EGL_CONFIG_ID: *out = no_config ? 0 : 1; break;
    case EGL_CONTEXT_CLIENT_TYPE: *out = client_api; break;
    case EGL_CONTEXT_CLIENT_VERSION: *out = context; break;
    case EGL_RENDER_BUFFER: *out = current && !surfaceless ? EGL_BACK_BUFFER : EGL_NONE; break;
    default: return fail(EGL_BAD_ATTRIBUTE);
  }
  return EGL_TRUE;
}
// The surfaceless platform has no native window objects. Only pbuffers
// and GL framebuffer objects are supported by this configuration.
EGLSurface eglCreateWindowSurface(EGLDisplay d, EGLConfig c, EGLNativeWindowType native, const EGLint *attrs) {
#ifdef KILN_WAYLAND
  if(d==DISPLAY && c==CONFIG && native && !window){
    struct wl_egl_window *w=(void*)native;
    if(w->version>=3 && w->surface){
      window=w;
      w->driver_private=w;
      w->resize_callback=resize_window;
      w->destroy_window_callback=destroy_window;
      surface=1;
      return SURFACE;
    }
  }
#endif
  fail(d != DISPLAY ? EGL_BAD_DISPLAY : c != CONFIG ? EGL_BAD_CONFIG : EGL_BAD_MATCH);
  return EGL_NO_SURFACE;
}
EGLBoolean eglSwapInterval(EGLDisplay d, EGLint interval) {
  if (d != DISPLAY || !initialized) return fail(EGL_BAD_DISPLAY);
  if (!current || surfaceless) return fail(EGL_BAD_SURFACE);
  // Single-buffered pbuffers do not have timed swaps.
  return EGL_TRUE;
}
EGLBoolean eglMakeCurrent(EGLDisplay d, EGLSurface draw, EGLSurface read, EGLContext ctx) {
  if (d != DISPLAY || !initialized)
    return fail(EGL_NOT_INITIALIZED);
  if (!ctx && !draw && !read) {
    if (!drain()) return fail(EGL_CONTEXT_LOST);
    current = 0;
    return EGL_TRUE;
  }
#ifdef KILN_WAYLAND
  uintptr_t id=(uintptr_t)ctx;
  if(!id||id>32||!(contexts&(1u<<(id-1))))return fail(EGL_BAD_CONTEXT);
  if(draw!=read || (draw && (draw!=SURFACE||!window)))return fail(EGL_BAD_SURFACE);
  int w=draw?window->width:width?width:1, h=draw?window->height:height?height:1;
  if(w<1||w>1920||h<1||h>1080)return fail(EGL_BAD_NATIVE_WINDOW);
  if(!drain())return fail(EGL_CONTEXT_LOST);
  current=1;
  bound=ctx;
  surfaceless=!draw;
  if(fd<0||w!=width||h!=height){
    if((fd<0&&!open_peer())||!call(M_initialize,ARGS(w,h,0,2),NULL,0)){
      if(fd>=0)close(fd);
      fd=-1;
      current=0;
      return fail(EGL_BAD_ACCESS);
    }
    width=w;height=h;
  }
  return EGL_TRUE;
#else
  if (!context || ctx != CONTEXT) return fail(EGL_BAD_CONTEXT);
  if ((draw || read) && (!surface || draw != SURFACE || read != SURFACE))
    return fail(EGL_BAD_MATCH);
  if (!drain()) return fail(EGL_CONTEXT_LOST);
  surfaceless = !draw;
  if (surfaceless && !surface) width = height = 1;
  if (fd >= 0) {
    current = 1;
    return EGL_TRUE;
  }
  struct {
    uint16_t family, reserved;
    uint32_t port, cid, pad;
  } addr = {AF_VSOCK, 0, 4281, 2, 0};
  fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0)
    return fail(EGL_BAD_ACCESS);
  current = 1;
  if (connect(fd, (struct sockaddr *)&addr, sizeof addr) ||
      !call(M_initialize, ARGS(width, height, client_api == EGL_OPENGL_API, surfaceless), NULL, 0)) {
    if (fd >= 0)
      close(fd);
    fd = -1;
    current = 0;
    return fail(EGL_BAD_ACCESS);
  }
  pack = unpack = 4;
  error = 0;
  return EGL_TRUE;
#endif
}
EGLContext eglGetCurrentContext(void) {
#ifdef KILN_WAYLAND
  return current?bound:NULL;
#else
  return current?CONTEXT:NULL;
#endif
}
EGLDisplay eglGetCurrentDisplay(void) { return current ? DISPLAY : NULL; }
EGLSurface eglGetCurrentSurface(EGLint which) { return current && !surfaceless ? SURFACE : NULL; }
EGLBoolean eglSwapBuffers(EGLDisplay d, EGLSurface s) {
  if (!current || surfaceless || d != DISPLAY || s != SURFACE)
    return fail(EGL_BAD_SURFACE);
#ifdef KILN_WAYLAND
  return present_window()?EGL_TRUE:fail(EGL_BAD_SURFACE);
#endif
  return call(M_swap, ARGS(), NULL, 0) ? EGL_TRUE : fail(EGL_CONTEXT_LOST);
}
EGLBoolean eglDestroyContext(EGLDisplay d, EGLContext c) {
#ifdef KILN_WAYLAND
  uintptr_t id=(uintptr_t)c;
  if(!id||id>32||!(contexts&(1u<<(id-1))))return fail(EGL_BAD_CONTEXT);
  contexts&=~(1u<<(id-1));
  if(bound==c)current=0;
  if(contexts)return EGL_TRUE;
#else
  if (d != DISPLAY || c != CONTEXT || !context)
    return fail(EGL_BAD_CONTEXT);
#endif
  drain();
  if (fd >= 0)
    close(fd);
  fd = -1;
  context = current = 0;
  return EGL_TRUE;
}
EGLBoolean eglDestroySurface(EGLDisplay d, EGLSurface s) {
  if (d != DISPLAY || s != SURFACE || !surface)
    return fail(EGL_BAD_SURFACE);
  if (!drain()) return fail(EGL_CONTEXT_LOST);
#ifdef KILN_WAYLAND
  if(window){
    window->driver_private=NULL;
    window->resize_callback=NULL;
    window->destroy_window_callback=NULL;
    window=NULL;
  }
#endif
  surface = current = 0;
  return EGL_TRUE;
}
EGLBoolean eglTerminate(EGLDisplay d) {
  if (d != DISPLAY)
    return fail(EGL_BAD_DISPLAY);
#ifdef KILN_WAYLAND
  if(surface)eglDestroySurface(d,SURFACE);
  while(contexts)eglDestroyContext(d,(EGLContext)(uintptr_t)(__builtin_ctz(contexts)+1));
  if(shm)wl_shm_destroy(shm);
  shm=NULL;
  wl_display=NULL;
  bound=NULL;
#else
  if (context)eglDestroyContext(d, CONTEXT);
#endif
  initialized = surface = 0;
  return EGL_TRUE;
}
EGLBoolean eglReleaseThread(void) {
  if (!drain()) return fail(EGL_CONTEXT_LOST);
  current = 0;
  return EGL_TRUE;
}
#endif
#ifdef KILN_MIR_APP
// QtWayland 5 links the core EGL 1.5 entry points. Accept its standard
// empty attribute lists. EGLAttrib is pointer-sized on this ABI.
EGLDisplay eglGetPlatformDisplay(EGLenum platform,void *native,const EGLAttrib *attrs) {
  if(attrs && attrs[0]!=EGL_NONE){fail(EGL_BAD_ATTRIBUTE);return EGL_NO_DISPLAY;}
  return eglGetPlatformDisplayEXT(platform,native,NULL);
}
EGLSurface eglCreatePlatformWindowSurface(EGLDisplay d,EGLConfig config,void *native,const EGLAttrib *attrs) {
  if(attrs && attrs[0]!=EGL_NONE){fail(EGL_BAD_ATTRIBUTE);return EGL_NO_SURFACE;}
  return eglCreateWindowSurface(d,config,native,NULL);
}
#endif
__eglMustCastToProperFunctionPointerType eglGetProcAddress(const char *name) {
#define PROC(fn)                                                                                   \
  if (!strcmp(name, #fn))                                                                          \
    return (__eglMustCastToProperFunctionPointerType)fn;
#if defined(KILN_WAYLAND) || defined(KILN_MIR_X11)
  PROC(glFenceSync) PROC(glDeleteSync) PROC(glClientWaitSync) PROC(glWaitSync)
#endif
#ifdef KILN_WAYLAND
  PROC(eglQueryDisplayAttribEXT)
  PROC(eglQueryDeviceStringEXT)
  PROC(eglQueryDeviceAttribEXT)
#endif
#ifdef KILN_MIR_APP
  PROC(eglCreatePlatformWindowSurface) PROC(eglGetPlatformDisplay)
#endif
#ifdef KILN_QT5
  PROC(glCompressedTexImage2D) PROC(glCompressedTexSubImage2D)
#endif
#include "procs.h"
  TRACE("missing %s\n",name);
  return NULL;
}
