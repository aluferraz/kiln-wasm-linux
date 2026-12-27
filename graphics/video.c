// libva VLD backend for complete VP8 / VP9 Profile 0 frame packets.
// One context per display, with Linux-resident I420 surfaces. An AF_VSOCK
// connection keeps the WebCodecs decoder and its inter-frame references.
#include <va/va_backend.h>
#include <va/va_drm.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <sys/socket.h>
#define MAX_BYTES (4u << 20)
#define CAP 129
#define CHECK(x, err)                                                                              \
  do {                                                                                             \
    if (!(x))                                                                                      \
      return VA_STATUS_ERROR_##err;                                                                \
  } while (0)
#define DRIVER(d) ((struct driver *)((VADriverContextP)(d))->pDriverData)
#define EXISTS(d, table, i) ((i) > 0 && (i) < CAP && DRIVER(d)->table[i].data)
struct buffer {
  uint8_t *data;
  uint32_t size, count, capacity;
  VABufferType type;
  VASurfaceID owner;
};
struct surface {
  uint8_t *data;
  uint32_t width, height, views;
};
struct driver {
  int fd, allocated;
  VAProfile config[CAP];
  struct surface surfaces[CAP];
  struct buffer buffers[CAP];
  VAImage images[CAP];
  uint32_t codec, w, h, target;
  uint8_t *packet;
  size_t length;
};
static const char vendor[] = "Kiln WebCodecs VP8/VP9 VLD";
static const VAImageFormat format420 = {
    .fourcc = VA_FOURCC_I420, .byte_order = VA_LSB_FIRST, .bits_per_pixel = 12};
static int transfer(int fd, void *buf, size_t n, int tx) {
  unsigned char *ptr = buf;
  while (n) {
    ssize_t count = tx ? send(fd, ptr, n, MSG_NOSIGNAL) : read(fd, ptr, n);
    if (count < 0 && errno == EINTR)
      continue;
    if (count <= 0)
      return 0;
    ptr += count;
    n -= count;
  }
  return 1;
}
static VAStatus init(VADriverContextP ctx, int allocated) {
  struct driver *s = calloc(1, sizeof *s);
  CHECK(s, ALLOCATION_FAILED);
  s->fd = -1;
  s->allocated = allocated;
  ctx->pDriverData = s;
  ctx->version_major = VA_MAJOR_VERSION;
  ctx->version_minor = VA_MINOR_VERSION;
  ctx->max_profiles = 2;
  ctx->max_entrypoints = 1;
  ctx->max_attributes = 3;
  ctx->max_image_formats = 1;
  ctx->max_subpic_formats = 1;
  ctx->max_display_attributes = 1;
  ctx->str_vendor = vendor;
  return VA_STATUS_SUCCESS;
}
VADisplay vaGetDisplayDRM(int fd) {
  if (fd < 0)
    return NULL;
  return calloc(1, sizeof(struct VADriverContext));
}
VAStatus vaInitialize(VADisplay d, int *major, int *minor) {
  CHECK(d, INVALID_DISPLAY);
  *major = VA_MAJOR_VERSION;
  *minor = VA_MINOR_VERSION;
  return init(d, 1);
}
VAStatus vaTerminate(VADisplay d) {
  CHECK(d && DRIVER(d), INVALID_DISPLAY);
  struct driver *s = DRIVER(d);
  if (s->fd >= 0)
    close(s->fd);
  for (int i = 1; i < CAP; i++) {
    free(s->surfaces[i].data);
    if (!s->buffers[i].owner)
      free(s->buffers[i].data);
  }
  free(s->packet);
  if (s->allocated)
    free(d);
  free(s);
  return 0;
}
const char *vaQueryVendorString(VADisplay d) { return vendor; }
int vaMaxNumProfiles(VADisplay d) { return 2; }
int vaMaxNumEntrypoints(VADisplay d) { return 1; }
int vaMaxNumConfigAttributes(VADisplay d) { return 3; }
int vaMaxNumImageFormats(VADisplay d) { return 1; }
VAStatus vaQueryConfigProfiles(VADisplay d, VAProfile *list, int *n) {
  *n = 2;
  list[0] = VAProfileVP8Version0_3;
  list[1] = VAProfileVP9Profile0;
  return 0;
}
VAStatus vaQueryConfigEntrypoints(VADisplay d, VAProfile p, VAEntrypoint *list, int *n) {
  CHECK(p == VAProfileVP8Version0_3 || p == VAProfileVP9Profile0, UNSUPPORTED_PROFILE);
  list[0] = VAEntrypointVLD;
  *n = 1;
  return 0;
}
VAStatus vaGetConfigAttributes(VADisplay d, VAProfile p, VAEntrypoint e, VAConfigAttrib *list,
                               int n) {
  CHECK(p == VAProfileVP8Version0_3 || p == VAProfileVP9Profile0, UNSUPPORTED_PROFILE);
  CHECK(e == VAEntrypointVLD, UNSUPPORTED_ENTRYPOINT);
  for (int i = 0; i < n; i++) {
    switch (list[i].type) {
    case VAConfigAttribRTFormat:
      list[i].value = VA_RT_FORMAT_YUV420;
      break;
    case VAConfigAttribMaxPictureWidth:
      list[i].value = 1920;
      break;
    case VAConfigAttribMaxPictureHeight:
      list[i].value = 1080;
      break;
    default:
      list[i].value = VA_ATTRIB_NOT_SUPPORTED;
    }
  }
  return 0;
}
VAStatus vaCreateConfig(VADisplay d, VAProfile p, VAEntrypoint e, VAConfigAttrib *list, int n,
                        VAConfigID *id) {
  VAStatus r = vaGetConfigAttributes(d, p, e, NULL, 0);
  if (r)
    return r;
  for (int i = 0; i < n; i++)
    if (list[i].type == VAConfigAttribRTFormat)
      CHECK(list[i].value == VA_RT_FORMAT_YUV420, UNSUPPORTED_RT_FORMAT);
  for (int i = 1; i < CAP; i++)
    if (!DRIVER(d)->config[i]) {
      DRIVER(d)->config[i] = p;
      *id = i;
      return 0;
    }
  return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
}
VAStatus vaDestroyConfig(VADisplay d, VAConfigID id) {
  CHECK(id < CAP && DRIVER(d)->config[id], INVALID_CONFIG);
  DRIVER(d)->config[id] = 0;
  return 0;
}
VAStatus vaQueryConfigAttributes(VADisplay d, VAConfigID id, VAProfile *p, VAEntrypoint *e,
                                 VAConfigAttrib *list, int *n) {
  CHECK(id < CAP && DRIVER(d)->config[id], INVALID_CONFIG);
  *p = DRIVER(d)->config[id];
  *e = VAEntrypointVLD;
  *n = 1;
  list[0] = (VAConfigAttrib){VAConfigAttribRTFormat, VA_RT_FORMAT_YUV420};
  return 0;
}
VAStatus vaQuerySurfaceAttributes(VADisplay d, VAConfigID id, VASurfaceAttrib *a, unsigned int *n) {
  CHECK(id < CAP && DRIVER(d)->config[id], INVALID_CONFIG);
  if (!a) {
    *n = 1;
    return 0;
  }
  CHECK(*n >= 1, MAX_NUM_EXCEEDED);
  a[0] = (VASurfaceAttrib){.type = VASurfaceAttribPixelFormat,
                           .flags = VA_SURFACE_ATTRIB_GETTABLE | VA_SURFACE_ATTRIB_SETTABLE,
                           .value = {.type = VAGenericValueTypeInteger, .value.i = VA_FOURCC_I420}};
  *n = 1;
  return 0;
}
static int valid_size(unsigned w, unsigned h) {
  return w && h && w <= 1920 && h <= 1080 && !((w | h) & 1);
}
VAStatus vaCreateSurfaces(VADisplay d, unsigned format, unsigned w, unsigned h, VASurfaceID *ids,
                          unsigned n, VASurfaceAttrib *a, unsigned count) {
  CHECK(format == VA_RT_FORMAT_YUV420, UNSUPPORTED_RT_FORMAT);
  CHECK(valid_size(w, h), RESOLUTION_NOT_SUPPORTED);
  for (unsigned i = 0; i < count; i++)
    if (a[i].type == VASurfaceAttribPixelFormat)
      CHECK(a[i].value.value.i == VA_FOURCC_I420, UNSUPPORTED_RT_FORMAT);
  unsigned used = 0;
  for (int i = 1; i < CAP && used < n; i++)
    if (!DRIVER(d)->surfaces[i].data) {
      uint8_t *data = calloc(1, w * h * 3 / 2);
      if (!data)
        break;
      DRIVER(d)->surfaces[i] = (struct surface){data, w, h};
      ids[used++] = i;
    }
  if (used < n) {
    vaDestroySurfaces(d, ids, used);
    return VA_STATUS_ERROR_ALLOCATION_FAILED;
  }
  return 0;
}
VAStatus vaDestroySurfaces(VADisplay d, VASurfaceID *ids, int n) {
  for (int i = 0; i < n; i++) {
    CHECK(EXISTS(d, surfaces, ids[i]), INVALID_SURFACE);
    CHECK(!DRIVER(d)->surfaces[ids[i]].views, SURFACE_BUSY);
    free(DRIVER(d)->surfaces[ids[i]].data);
    DRIVER(d)->surfaces[ids[i]] = (struct surface){0};
  }
  return 0;
}
VAStatus vaCreateContext(VADisplay d, VAConfigID config, int w, int h, int flag,
                         VASurfaceID *targets, int count, VAContextID *ctx) {
  struct driver *s = DRIVER(d);
  CHECK(config < CAP && s->config[config], INVALID_CONFIG);
  CHECK(valid_size(w, h), RESOLUTION_NOT_SUPPORTED);
  CHECK(s->fd < 0, MAX_NUM_EXCEEDED);
  int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
  CHECK(fd >= 0, OPERATION_FAILED);
  struct {
    uint16_t family, reserved;
    uint32_t port, cid, pad;
  } addr = {AF_VSOCK, 0, 4283, 2, 0};
  uint32_t setup[3] = {s->config[config] == VAProfileVP8Version0_3 ? 8 : 9, w, h}, status;
  if (connect(fd, (struct sockaddr *)&addr, sizeof addr) || !transfer(fd, setup, 12, 1) ||
      !transfer(fd, &status, 4, 0) || status) {
    close(fd);
    return VA_STATUS_ERROR_OPERATION_FAILED;
  }
  s->codec = setup[0];
  s->fd = fd;
  s->w = w;
  s->h = h;
  *ctx = 1;
  return 0;
}
VAStatus vaDestroyContext(VADisplay d, VAContextID ctx) {
  struct driver *s = DRIVER(d);
  CHECK(ctx == 1 && s->fd >= 0, INVALID_CONTEXT);
  close(s->fd);
  s->fd = -1;
  s->target = 0;
  return 0;
}
VAStatus vaCreateBuffer(VADisplay d, VAContextID ctx, VABufferType type, unsigned size, unsigned n,
                        void *data, VABufferID *id) {
  CHECK(size && n && size <= MAX_BYTES / n, INVALID_PARAMETER);
  for (int i = 1; i < CAP; i++)
    if (!DRIVER(d)->buffers[i].data) {
      void *bytes = calloc(n, size);
      CHECK(bytes, ALLOCATION_FAILED);
      if (data)
        memcpy(bytes, data, n * size);
      DRIVER(d)->buffers[i] = (struct buffer){bytes, size, n, n, type};
      *id = i;
      return 0;
    }
  return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
}
VAStatus vaBufferSetNumElements(VADisplay d, VABufferID id, unsigned n) {
  CHECK(EXISTS(d, buffers, id), INVALID_BUFFER);
  CHECK(n <= DRIVER(d)->buffers[id].capacity, INVALID_PARAMETER);
  DRIVER(d)->buffers[id].count = n;
  return 0;
}
VAStatus vaMapBuffer(VADisplay d, VABufferID id, void **ptr) {
  CHECK(EXISTS(d, buffers, id), INVALID_BUFFER);
  *ptr = DRIVER(d)->buffers[id].data;
  return 0;
}
VAStatus vaUnmapBuffer(VADisplay d, VABufferID id) {
  CHECK(EXISTS(d, buffers, id), INVALID_BUFFER);
  return 0;
}
VAStatus vaDestroyBuffer(VADisplay d, VABufferID id) {
  CHECK(EXISTS(d, buffers, id), INVALID_BUFFER);
  struct buffer *b = &DRIVER(d)->buffers[id];
  if (b->owner)
    DRIVER(d)->surfaces[b->owner].views--;
  else
    free(b->data);
  *b = (struct buffer){0};
  DRIVER(d)->images[id] = (VAImage){0};
  return 0;
}
VAStatus vaBeginPicture(VADisplay d, VAContextID ctx, VASurfaceID target) {
  struct driver *s = DRIVER(d);
  CHECK(ctx == 1 && s->fd >= 0, INVALID_CONTEXT);
  CHECK(EXISTS(d, surfaces, target) && s->surfaces[target].width == s->w &&
            s->surfaces[target].height == s->h,
        INVALID_SURFACE);
  CHECK(!s->surfaces[target].views, SURFACE_BUSY);
  s->target = target;
  s->length = 0;
  return 0;
}
VAStatus vaRenderPicture(VADisplay d, VAContextID ctx, VABufferID *ids, int n) {
  struct driver *s = DRIVER(d);
  CHECK(ctx == 1 && s->fd >= 0 && s->target, INVALID_CONTEXT);
  for (int i = 0; i < n; i++) {
    CHECK(EXISTS(d, buffers, ids[i]), INVALID_BUFFER);
    struct buffer *b = &s->buffers[ids[i]];
    if (b->type != VASliceDataBufferType)
      continue;
    size_t len = b->size * b->count;
    CHECK(len <= MAX_BYTES - s->length, INVALID_PARAMETER);
    void *data = realloc(s->packet, s->length + len);
    CHECK(data, ALLOCATION_FAILED);
    s->packet = data;
    memcpy(s->packet + s->length, b->data, len);
    s->length += len;
  }
  return 0;
}
VAStatus vaEndPicture(VADisplay d, VAContextID ctx) {
  struct driver *s = DRIVER(d);
  CHECK(ctx == 1 && s->fd >= 0 && EXISTS(d, surfaces, s->target), INVALID_CONTEXT);
  CHECK(s->length >= 3, INVALID_PARAMETER);
  int key = s->codec == 8 ? !(s->packet[0] & 1) : !(s->packet[0] & 4);
  uint32_t request[2] = {s->length, key}, status;
  uint8_t *dest = s->surfaces[s->target].data;
  s->target = 0;
  CHECK(transfer(s->fd, request, 8, 1) && transfer(s->fd, s->packet, s->length, 1) &&
            transfer(s->fd, &status, 4, 0) && !status &&
            transfer(s->fd, dest, s->w * s->h * 3 / 2, 0),
        DECODING_ERROR);
  return 0;
}
VAStatus vaSyncSurface(VADisplay d, VASurfaceID id) {
  CHECK(EXISTS(d, surfaces, id), INVALID_SURFACE);
  return 0;
}
VAStatus vaSyncSurface2(VADisplay d, VASurfaceID id, uint64_t timeout) {
  return vaSyncSurface(d, id);
}
VAStatus vaQuerySurfaceStatus(VADisplay d, VASurfaceID id, VASurfaceStatus *status) {
  CHECK(EXISTS(d, surfaces, id), INVALID_SURFACE);
  *status = VASurfaceReady;
  return 0;
}
VAStatus vaQueryImageFormats(VADisplay d, VAImageFormat *formats, int *count) {
  *formats = format420;
  *count = 1;
  return 0;
}
VAStatus vaCreateImage(VADisplay d, VAImageFormat *format, int w, int h, VAImage *img) {
  CHECK(format->fourcc == VA_FOURCC_I420 && valid_size(w, h), INVALID_IMAGE_FORMAT);
  VABufferID id;
  VAStatus result = vaCreateBuffer(d, 0, VAImageBufferType, w * h * 3 / 2, 1, NULL, &id);
  if (result)
    return result;
  *img = (VAImage){.image_id = id,
                   .buf = id,
                   .format = format420,
                   .width = w,
                   .height = h,
                   .data_size = w * h * 3 / 2,
                   .num_planes = 3,
                   .pitches = {w, w / 2, w / 2},
                   .offsets = {0, w * h, w * h * 5 / 4}};
  DRIVER(d)->images[id] = *img;
  return 0;
}
// A derived image aliases the decoded surface until vaDestroyImage.
VAStatus vaDeriveImage(VADisplay d, VASurfaceID id, VAImage *img) {
  CHECK(EXISTS(d, surfaces, id), INVALID_SURFACE);
  struct surface *s = &DRIVER(d)->surfaces[id];
  unsigned w = s->width, h = s->height;
  for (int i = 1; i < CAP; i++)
    if (!DRIVER(d)->buffers[i].data) {
      DRIVER(d)->buffers[i] = (struct buffer){s->data, w * h * 3 / 2, 1, 1, VAImageBufferType, id};
      s->views++;
      *img = (VAImage){.image_id = i,
                       .buf = i,
                       .format = format420,
                       .width = w,
                       .height = h,
                       .data_size = w * h * 3 / 2,
                       .num_planes = 3,
                       .pitches = {w, w / 2, w / 2},
                       .offsets = {0, w * h, w * h * 5 / 4}};
      DRIVER(d)->images[i] = *img;
      return 0;
    }
  return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
}
VAStatus vaGetImage(VADisplay d, VASurfaceID surface, int x, int y, unsigned w, unsigned h,
                    VAImageID id) {
  CHECK(EXISTS(d, surfaces, surface), INVALID_SURFACE);
  CHECK(EXISTS(d, buffers, id) && DRIVER(d)->images[id].image_id == id, INVALID_IMAGE);
  struct surface *s = &DRIVER(d)->surfaces[surface];
  VAImage *img = &DRIVER(d)->images[id];
  struct buffer *b = &DRIVER(d)->buffers[id];
  CHECK(!x && !y && s->width == w && s->height == h && img->width == w && img->height == h &&
            b->size >= img->data_size,
        INVALID_PARAMETER);
  if (b->data != s->data)
    memcpy(b->data, s->data, img->data_size);
  return 0;
}
VAStatus vaDestroyImage(VADisplay d, VAImageID id) {
  CHECK(EXISTS(d, buffers, id) && DRIVER(d)->images[id].image_id == id, INVALID_IMAGE);
  DRIVER(d)->images[id] = (VAImage){0};
  return vaDestroyBuffer(d, id);
}
#ifdef VA_BACKEND
#include "va-callbacks.h"
VAStatus __vaDriverInit_1_17(VADriverContextP ctx) {
  *ctx->vtable = callbacks;
  return init(ctx, 0);
}
#endif
