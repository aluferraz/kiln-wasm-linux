// A bounded Linux AF_VSOCK client. All calculations execute on the browser's
// WebGPU device. The JSON protocol works with ordinary shell redirection.
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#define LIMIT (4u * 1024 * 1024)
static void fail(const char *s) {
  perror(s);
  exit(1);
}
static void transfer(int fd, void *data, size_t size, int sending) {
  unsigned char *p = data;
  while (size) {
    ssize_t n = sending ? write(fd, p, size) : read(fd, p, size);
    if (n < 0 && errno == EINTR)
      continue;
    if (n == 0)
      errno = ECONNRESET;
    if (n <= 0)
      fail("webgpu channel");
    p += n;
    size -= n;
  }
}
// The Kiln virtio-gpu scanout uses 800x600 BGRX pixels. Exercise the
// generic Linux framebuffer ABI independently of the compute transport.
static int framebuffer(void) {
  int fd = open("/dev/fb0", O_WRONLY);
  if (fd < 0)
    fail("/dev/fb0");
  uint8_t *pixels = malloc(800 * 600 * 4);
  if (!pixels)
    fail("frame allocation");
  for (int y = 0; y < 600; y++) {
    for (int x = 0; x < 800; x++) {
      uint8_t *px = pixels + (y * 800 + x) * 4;
      int radius = (x - 400) * (x - 400) + (y - 300) * (y - 300);
      int line = (radius / 2400) % 10;
      px[0] = line ? 45 + 180 * x / 800 : 245;
      px[1] = line ? 32 + 180 * y / 600 : 230;
      px[2] = line ? 250 - 200 * x / 800 : 255;
      px[3] = 0;
    }
  }
  transfer(fd, pixels, 800 * 600 * 4, 1);
  free(pixels);
  close(fd);
  puts("Wrote 800x600 pixels to /dev/fb0");
  return 0;
}
int main(int argc, char **argv) {
  const char *cmd = argc > 1 ? argv[1] : "info";
  if (!strcmp(cmd, "fb"))
    return framebuffer();
  char *body = malloc(LIMIT + 1);
  if (!body)
    fail("allocate");
  if (!strcmp(cmd, "run")) {
    size_t n = fread(body, 1, LIMIT + 1, stdin);
    if (!n || n > LIMIT || ferror(stdin)) {
      fprintf(stderr, "Expected 1 to 4194304 bytes of JSON on stdin\n");
      return 2;
    }
    body[n] = 0;
  } else if (!strcmp(cmd, "info"))
    strcpy(body, "{\"op\":\"info\"}");
  else if (!strcmp(cmd, "demo") || !strcmp(cmd, "mandelbrot"))
    strcpy(body, "{\"op\":\"mandelbrot\",\"width\":960,\"height\":600,\"iterations\":200}");
  else if (!strcmp(cmd, "matmul"))
    strcpy(body, "{\"op\":\"matmul\",\"m\":2,\"k\":2,\"n\":2,\"a\":[1,2,3,4],\"b\":[5,6,7,8]}");
  else {
    fprintf(stderr, "Usage: webgpu info | demo | fb | matmul | run < request.json\n"
                    "Operations: add, matmul, mandelbrot, info\n");
    return 2;
  }
  int fd = socket(AF_VSOCK, SOCK_STREAM, 0);
  if (fd < 0)
    fail("WebGPU requires browser graphics");
  struct {
    uint16_t family, reserved;
    uint32_t port, cid;
    uint8_t padding[4];
  } address = {AF_VSOCK, 0, 4280, 2, {0}};
  if (connect(fd, (struct sockaddr *)&address, sizeof address))
    fail("WebGPU host unavailable");
  uint32_t n = strlen(body);
  transfer(fd, &n, 4, 1);
  transfer(fd, body, n, 1);
  transfer(fd, &n, 4, 0);
  if (!n || n > LIMIT) {
    fprintf(stderr, "Invalid WebGPU reply size\n");
    return 1;
  }
  transfer(fd, body, n, 0);
  close(fd);
  body[n] = 0;
  int failed = !strncmp(body, "{\"error\":", 9);
  fprintf(failed ? stderr : stdout, "%s\n", body);
  free(body);
  return failed;
}
