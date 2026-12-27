// Copy the guest X11 root window to Kiln's 800x600 BGRX Linux framebuffer.
// All X requests and input injection stay on the guest's Unix-domain socket.
#define _POSIX_C_SOURCE 200809L
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XTest.h>
#include <X11/extensions/Xdamage.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/vm_sockets.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { WIDTH = 800, HEIGHT = 600 };
static void fail(const char *label) {
  perror(label);
  exit(1);
}
static int number(const char *s, int max) {
  char *end;
  long n = strtol(s, &end, 10);
  if (!*s || *end || n < 0 || n > max) {
    fprintf(stderr, "Out of range: %s\n", s);
    exit(2);
  }
  return (int)n;
}
static Display *connect_display(void) {
  Display *d = XOpenDisplay(NULL);
  if (!d) {
    fprintf(stderr, "Cannot open X display %s\n", XDisplayName(NULL));
    exit(1);
  }
  return d;
}
static void render(Display *d, int fd) {
  XImage *img = XGetImage(d, DefaultRootWindow(d), 0, 0, WIDTH, HEIGHT, AllPlanes, ZPixmap);
  if (!img || img->byte_order != LSBFirst || img->bits_per_pixel != 32 ||
      img->red_mask != 0xff0000 || img->green_mask != 0xff00 || img->blue_mask != 0xff ||
      img->bytes_per_line != WIDTH * 4) {
    fprintf(stderr, "Expected an 800x600 X11 screen with 32-bit BGRX storage\n");
    exit(1);
  }
  if (lseek(fd, 0, SEEK_SET) < 0)
    fail("seek framebuffer");
  for (size_t offset = 0; offset < WIDTH * HEIGHT * 4;) {
    ssize_t n = write(fd, img->data + offset, WIDTH * HEIGHT * 4 - offset);
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0)
      fail("write framebuffer");
    offset += n;
  }
  XDestroyImage(img);
}
// This guest initiates the connection to the canvas device. There is
// no TCP listener and no command channel. Each record is three LE u32s.
static void input(Display *d) {
  int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0)
    fail("vsock");
  struct sockaddr_vm host = {.svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_HOST, .svm_port = 4290};
  if (connect(fd, (struct sockaddr *)&host, sizeof host))
    fail("canvas input unavailable");
  for (;;) {
    uint32_t msg[3];
    ssize_t n = recv(fd, msg, sizeof msg, MSG_WAITALL);
    if (!n)
      break;
    if (n < 0 && errno == EINTR)
      continue;
    if (n != sizeof msg)
      fail("incomplete input event");
    uint32_t a = msg[1], b = msg[2];
    if (msg[0] == 1 && a < WIDTH && b < HEIGHT)
      XTestFakeMotionEvent(d, DefaultScreen(d), a, b, 0);
    if (msg[0] == 2 && a > 0 && a <= 9 && b <= 1)
      XTestFakeButtonEvent(d, a, b, 0);
    if (msg[0] == 3 && b <= 1) {
      KeyCode key = XKeysymToKeycode(d, a);
      if (key)
        XTestFakeKeyEvent(d, key, b, 0);
    }
    XFlush(d);
  }
  close(fd);
}

static void relay(Display *d, int fd) {
  int first, error;
  Damage damage = 0;
  if (XDamageQueryExtension(d, &first, &error))
    damage = XDamageCreate(d, DefaultRootWindow(d), XDamageReportNonEmpty);
  struct pollfd connection = {ConnectionNumber(d), POLLIN, 0};
  for (;;) {
    if (damage)
      XDamageSubtract(d, damage, None, None);
    render(d, fd);
    // Coalesce bursts, then sleep until X reports a dirty screen.
    nanosleep(&(struct timespec){0, 100000000}, NULL);
    if (!damage || !XPending(d)) {
      int rc = poll(&connection, 1, damage ? 5000 : 500);
      if (rc < 0 && errno != EINTR)
        fail("X11 poll");
    }
    while (XPending(d)) {
      XEvent ev;
      XNextEvent(d, &ev);
    }
  }
}
int main(int argc, char **argv) {
  Display *d = connect_display();
  if (argc == 2 && !strcmp(argv[1], "ready")) {
    printf("Connected to %s\n", DisplayString(d));
  } else if (argc == 2 && !strcmp(argv[1], "relay")) {
    int fd = open("/dev/fb0", O_WRONLY | O_CLOEXEC);
    if (fd < 0)
      fail("/dev/fb0");
    relay(d, fd);
  } else if (argc == 2 && !strcmp(argv[1], "input")) {
    input(d);
  } else if (argc == 3 && !strcmp(argv[1], "capture")) {
    int fd = open(argv[2], O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0)
      fail(argv[2]);
    render(d, fd);
    if (close(fd))
      fail("close capture");
  } else if (argc == 4 && !strcmp(argv[1], "move")) {
    XTestFakeMotionEvent(d, DefaultScreen(d), number(argv[2], WIDTH - 1),
                         number(argv[3], HEIGHT - 1), 0);
  } else if (argc == 3 && !strcmp(argv[1], "click")) {
    int button = number(argv[2], 9);
    if (!button)
      return 2;
    XTestFakeButtonEvent(d, button, True, 0);
    XTestFakeButtonEvent(d, button, False, 0);
  } else if (argc == 3 && !strcmp(argv[1], "key")) {
    KeyCode code = XKeysymToKeycode(d, XStringToKeysym(argv[2]));
    if (!code)
      return 2;
    XTestFakeKeyEvent(d, code, True, 0);
    XTestFakeKeyEvent(d, code, False, 0);
  } else {
    fprintf(stderr, "Usage: kiln-x11 ready | relay | input | capture PATH | move X Y | click "
                    "BUTTON | key KEYSYM\n");
    return 2;
  }
  XSync(d, False);
  XCloseDisplay(d);
  return 0;
}
