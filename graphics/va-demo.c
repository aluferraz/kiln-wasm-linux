// Decode a keyframe followed by a dependent frame. The test packets
// are generated from synthetic YUV planes by graphics/encode.c.
#include <va/va.h>
#include <va/va_drm.h>
#include <stdio.h>
#include <stdlib.h>
#include <fcntl.h>
#include <unistd.h>
#include "frames.h"
#define CHECK(expr)                                                                                \
  do {                                                                                             \
    VAStatus code = (expr);                                                                        \
    if (code) {                                                                                    \
      printf("VA error %d at line %d\n", code, __LINE__);                                          \
      exit(1);                                                                                     \
    }                                                                                              \
  } while (0)
static void decode(VADisplay d, int codec, VAProfile profile, unsigned char *first, unsigned n,
                   unsigned char *second, unsigned m) {
  VAConfigID config;
  VAContextID ctx;
  VASurfaceID surfaces[2];
  CHECK(vaCreateConfig(d, profile, VAEntrypointVLD, NULL, 0, &config));
  CHECK(vaCreateSurfaces(d, VA_RT_FORMAT_YUV420, 64, 48, surfaces, 2, NULL, 0));
  CHECK(vaCreateContext(d, config, 64, 48, VA_PROGRESSIVE, surfaces, 2, &ctx));
  VAImageFormat fmt;
  int count = 0;
  CHECK(vaQueryImageFormats(d, &fmt, &count));
  if (count != 1 || fmt.fourcc != VA_FOURCC_I420)
    exit(2);
  VAImage image;
  CHECK(vaCreateImage(d, &fmt, 64, 48, &image));
  for (int i = 0; i < 2; i++) {
    VABufferID slice;
    CHECK(vaCreateBuffer(d, ctx, VASliceDataBufferType, i ? m : n, 1, i ? second : first, &slice));
    CHECK(vaBeginPicture(d, ctx, surfaces[i]));
    CHECK(vaRenderPicture(d, ctx, &slice, 1));
    CHECK(vaEndPicture(d, ctx));
    CHECK(vaDestroyBuffer(d, slice));
    CHECK(vaSyncSurface(d, surfaces[i]));
    CHECK(vaGetImage(d, surfaces[i], 0, 0, 64, 48, image.image_id));
    unsigned char *bytes;
    CHECK(vaMapBuffer(d, image.buf, (void **)&bytes));
    const int expected[] = {i ? 160 : 70, 100, 190};
    for (int p = 0; p < 3; p++) {
      int w = p ? 32 : 64, h = p ? 24 : 48;
      for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) {
          int actual = bytes[image.offsets[p] + image.pitches[p] * y + x];
          if (abs(actual - expected[p]) > 3) {
            printf("Mismatch %d vs %d\n", actual, expected[p]);
            exit(2);
          }
        }
    }
    printf("VP%d %s YUV %u %u %u\n", codec, i ? "delta" : "key", bytes[0], bytes[image.offsets[1]],
           bytes[image.offsets[2]]);
    CHECK(vaUnmapBuffer(d, image.buf));
    VAImage view;
    CHECK(vaDeriveImage(d, surfaces[i], &view));
    CHECK(vaMapBuffer(d, view.buf, (void **)&bytes));
    if (abs(bytes[0] - expected[0]) > 3)
      exit(2);
    CHECK(vaUnmapBuffer(d, view.buf));
    CHECK(vaDestroyImage(d, view.image_id));
  }
  CHECK(vaDestroyImage(d, image.image_id));
  CHECK(vaDestroyContext(d, ctx));
  CHECK(vaDestroySurfaces(d, surfaces, 2));
  CHECK(vaDestroyConfig(d, config));
}
int main(void) {
  int fd = open("/dev/dri/card0", O_RDWR);
  if (fd < 0) {
    perror("/dev/dri/card0");
    return 1;
  }
  VADisplay d = vaGetDisplayDRM(fd);
  if (!d) {
    puts("No VA display");
    return 1;
  }
  int major, minor;
  CHECK(vaInitialize(d, &major, &minor));
  printf("VA-API %d.%d %s\n", major, minor, vaQueryVendorString(d));
  decode(d, 8, VAProfileVP8Version0_3, vp8_0, sizeof vp8_0, vp8_1, sizeof vp8_1);
  decode(d, 9, VAProfileVP9Profile0, vp9_0, sizeof vp9_0, vp9_1, sizeof vp9_1);
  CHECK(vaTerminate(d));
  close(fd);
  puts("VP8 and VP9 decode verified");
  return 0;
}
