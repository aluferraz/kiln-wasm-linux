// Loaded by the guest's GNOME Shell only. Use the Mutter/Clutter 51 ABI
// shipped with Ubuntu 26.10. No host devices, TCP listener or input thread.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

// These symbols resolve from GNOME Shell and its linked libraries.
extern void *meta_context_get_backend(void *);
extern void *meta_backend_get_default_seat(void *);
extern void *clutter_seat_create_virtual_device(void *, int);
extern void clutter_virtual_input_device_notify_absolute_motion(void *, int64_t, double, double);
extern void clutter_virtual_input_device_notify_button(void *, int64_t, unsigned, int);
extern void clutter_virtual_input_device_notify_keyval(void *, int64_t, unsigned, int);
extern void clutter_virtual_input_device_notify_discrete_scroll(void *, int64_t, int, int);
extern int64_t g_get_monotonic_time(void);
extern void g_object_unref(void *);
extern unsigned g_unix_fd_add(int, unsigned, int (*)(int, unsigned, void *), void *);

static void *pointer, *keyboard;

static void forward(unsigned op, unsigned a, unsigned b) {
    int64_t t = g_get_monotonic_time();
    if (op == 1 && a < 16384 && b < 16384)
        clutter_virtual_input_device_notify_absolute_motion(pointer, t, a, b);
    if (op == 2 && a >= 1 && a <= 3 && b <= 1)
        clutter_virtual_input_device_notify_button(pointer, t, a, b);
    if (op == 2 && (a == 4 || a == 5) && b == 1)
        clutter_virtual_input_device_notify_discrete_scroll(pointer, t, a - 4, 1);
    if (op == 3 && a && a <= 0xffff && b <= 1)
        clutter_virtual_input_device_notify_keyval(keyboard, t, a, b);
}

// The GLib main loop owns both devices. Keep partial LE u32 triples
// across callbacks and yield to the compositor between batches.
static int receive(int fd, unsigned condition, void *data) {
    (void)condition;
    (void)data;
    static uint32_t msg[3];
    static size_t have;
    for (int i = 0; i < 64; i++) {
        ssize_t n = read(fd, (char *)msg + have, sizeof msg - have);
        if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 1;
        if (n <= 0) {
            close(fd);
            g_object_unref(pointer);
            g_object_unref(keyboard);
            return 0;
        }
        have += n;
        if (have == sizeof msg) {
            forward(msg[0], msg[1], msg[2]);
            have = 0;
        }
    }
    return 1;
}

static int input_fd(void) {
#ifdef KILN_INPUT_TEST
    return open("/tmp/kiln-input", O_RDONLY | O_CLOEXEC);
#else
    int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    struct sockaddr_vm host = {.svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_HOST, .svm_port = 4293};
    if (connect(fd, (struct sockaddr *)&host, sizeof host) == 0) return fd;
    close(fd);
    return -1;
#endif
}

int meta_context_start(void *context, void **error) {
    int (*start)(void *, void **) = dlsym(RTLD_NEXT, "meta_context_start");
    unsetenv("LD_PRELOAD");
    if (!start || !start(context, error)) return 0;
    int fd = input_fd();
    if (fd < 0 || fcntl(fd, F_SETFL, O_NONBLOCK) < 0) {
        perror("GNOME canvas input");
        if (fd >= 0) close(fd);
        return 1;
    }
    void *seat = meta_backend_get_default_seat(meta_context_get_backend(context));
    pointer = clutter_seat_create_virtual_device(seat, 0);
    keyboard = clutter_seat_create_virtual_device(seat, 1);
    if (!pointer || !keyboard) {
        if (pointer) g_object_unref(pointer);
        if (keyboard) g_object_unref(keyboard);
        close(fd);
        fputs("GNOME virtual devices unavailable\n", stderr);
        return 1;
    }
    g_unix_fd_add(fd, 1 | 8 | 16, receive, NULL); // G_IO_IN | G_IO_ERR | G_IO_HUP
    fputs("GNOME canvas input ready\n", stderr);
    return 1;
}
