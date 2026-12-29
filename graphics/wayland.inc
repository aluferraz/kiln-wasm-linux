// The guest owns a Wayland buffer until the compositor releases it. Each
// commit gets a new anonymous file so the GPU never overwrites a live frame.
#include <fcntl.h>
#include <sys/mman.h>
#include <wayland-client.h>
#include <wayland-egl-backend.h>
#ifdef KILN_GL_TEST
#include <stdio.h>
#include <sys/un.h>
#define TRACE(...) fprintf(stderr, __VA_ARGS__)
#else
#define TRACE(...) ((void)0)
#endif
static struct wl_display *wl_display;
static struct wl_shm *shm;
static struct wl_egl_window *window;
static void global(void *data, struct wl_registry *r, uint32_t id, const char *type,
                   uint32_t version) {
  if (!shm && !strcmp(type, "wl_shm"))
    shm = wl_registry_bind(r, id, &wl_shm_interface, 1);
}
static void removed(void *data, struct wl_registry *r, uint32_t id) {}
static const struct wl_registry_listener registry_listener = {global, removed};
static int get_shm(void) {
  if (shm)
    return 1;
  struct wl_registry *r = wl_display_get_registry(wl_display);
  if (!r)
    return 0;
  wl_registry_add_listener(r, &registry_listener, NULL);
  int ok = wl_display_roundtrip(wl_display);
  wl_registry_destroy(r);
  return ok >= 0 && shm;
}
static void resize_window(struct wl_egl_window *w, void *data) {
  if (!current || surfaceless || window != w || w->width < 1 || w->height < 1 || w->width > 1920 ||
      w->height > 1080)
    return;
  if (call(M_initialize, ARGS(w->width, w->height, 0, 2), NULL, 0)) {
    width = w->width;
    height = w->height;
  }
}
static void destroy_window(void *data) {
  if (window == data)
    window = NULL;
}
static int present_window(void) {
  if (!window || !window->surface || !get_shm())
    return 0;
  int w = window->width, h = window->height;
  if (w != width || h != height || w < 1 || h < 1 || w > 1920 || h > 1080)
    return 0;
  size_t length = (size_t)w * h * 4, received = 0;
  // Only opt in with the matching Shell preload. Stock libwayland-server
  // requests a writable shared mapping, which F_SEAL_WRITE would reject.
  const char *frames = getenv("KILN_SEALED_FRAMES");
  int seal = frames && !strcmp(frames, "1");
  int file = memfd_create("kiln-window", MFD_CLOEXEC | (seal ? MFD_ALLOW_SEALING : 0));
  if (file < 0)
    return 0;
  if (ftruncate(file, length)) {
    close(file);
    return 0;
  }
  void *data = mmap(NULL, length, PROT_READ | PROT_WRITE, MAP_SHARED, file, 0);
  if (data == MAP_FAILED) {
    close(file);
    return 0;
  }
  rpc(M_swap, ARGS(), NULL, 0, data, length, &received);
  munmap(data, length);
  if (received != length) {
    close(file);
    return 0;
  }
  // A failed seal leaves a normal wl_shm pool. Shell checks the seals on
  // the received fd before taking a private snapshot.
  if (seal && fcntl(file, F_ADD_SEALS, F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL) < 0)
    TRACE("kiln-window: sealing failed: %s\n", strerror(errno));
  struct wl_shm_pool *pool = wl_shm_create_pool(shm, file, length);
  close(file);
  if (!pool)
    return 0;
  struct wl_buffer *buffer =
      wl_shm_pool_create_buffer(pool, 0, w, h, w * 4, WL_SHM_FORMAT_ARGB8888);
  wl_shm_pool_destroy(pool);
  if (!buffer)
    return 0;
  wl_surface_attach(window->surface, buffer, 0, 0);
  wl_surface_damage(window->surface, 0, 0, INT32_MAX, INT32_MAX);
  wl_surface_commit(window->surface);
  wl_buffer_destroy(buffer);
  window->attached_width = w;
  window->attached_height = h;
  return wl_display_flush(wl_display) >= 0 || errno == EAGAIN;
}
static unsigned contexts;
static EGLContext bound;
static int open_peer(void) {
#ifdef KILN_GL_TEST
  struct sockaddr_un addr = {.sun_family = AF_UNIX, .sun_path = "/tmp/testgl"};
  fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
#else
  struct {
    uint16_t family, reserved;
    uint32_t port, cid, pad;
  } addr = {AF_VSOCK, 0, 4281, 2, 0};
  fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
#endif
  return fd >= 0 && !connect(fd, (struct sockaddr *)&addr, sizeof addr);
}

static int egl_device;
EGLBoolean eglQueryDisplayAttribEXT(EGLDisplay d, EGLint attribute, EGLAttrib *value) {
  if (d != (EGLDisplay)&initialized || attribute != EGL_DEVICE_EXT || !value) {
    last = EGL_BAD_ATTRIBUTE;
    return EGL_FALSE;
  }
  *value = (EGLAttrib)&egl_device;
  return EGL_TRUE;
}
const char *eglQueryDeviceStringEXT(EGLDeviceEXT device, EGLint name) {
  if (device == (EGLDeviceEXT)&egl_device && name == EGL_EXTENSIONS)
    return "";
  last = EGL_BAD_PARAMETER;
  return NULL;
}
EGLBoolean eglQueryDeviceAttribEXT(EGLDeviceEXT device, EGLint attribute, EGLAttrib *value) {
  last = EGL_BAD_ATTRIBUTE;
  return EGL_FALSE;
}

// GL sync objects keep the browser's command-stream ordering. WebGL 2
// accepts only a zero client timeout. Poll from the guest for longer waits.
GLsync glFenceSync(GLenum condition, GLbitfield flags) {
  return (GLsync)(uintptr_t)call(M_fenceSync, ARGS(condition, flags), NULL, 0);
}
void glDeleteSync(GLsync sync) {
  if (sync)
    call(M_deleteSync, ARGS((uintptr_t)sync), NULL, 0);
}
GLenum glClientWaitSync(GLsync sync, GLbitfield flags, GLuint64 timeout) {
  for (;;) {
    GLenum state = call(M_clientWaitSync, ARGS((uintptr_t)sync, flags, 0), NULL, 0);
    if (state != GL_TIMEOUT_EXPIRED || !timeout)
      return state;
    flags = 0;
    if (timeout < 1000000)
      return GL_TIMEOUT_EXPIRED;
    usleep(1000);
    timeout -= 1000000;
  }
}
void glWaitSync(GLsync sync, GLbitfield flags, GLuint64 timeout) {
  if (timeout != GL_TIMEOUT_IGNORED) {
    error = GL_INVALID_VALUE;
    return;
  }
  call(M_waitSync, ARGS((uintptr_t)sync, flags), NULL, 0);
}
