// Loaded by the guest's GNOME Shell only. Use the Mutter/Clutter 51 ABI
// shipped with Ubuntu 26.10. No host devices, TCP listener or input thread.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

// Ubuntu's libwayland-server maps wl_shm pools via mmap64, requesting
// write access even for input frames. A sealed, fixed-size EGL frame can
// be read privately, avoiding a guest kernel copy on every pixel load.
static int immutable_frame(int fd, size_t length) {
    const int required = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL;
    int seals = fcntl(fd, F_GET_SEALS);
    if (seals < 0 || (seals & required) != required) return 0;
    struct stat st;
    if (fstat(fd, &st) || st.st_size != (off_t)length) return 0;
    static const char name[] = "/memfd:kiln-window (deleted)";
    char path[40], target[sizeof name];
    snprintf(path, sizeof path, "/proc/self/fd/%d", fd);
    return readlink(path, target, sizeof target) == sizeof name - 1 &&
           !memcmp(target, name, sizeof name - 1);
}

void *mmap64(void *addr, size_t length, int prot, int flags, int fd, off64_t offset) {
    if (!addr && !offset && fd >= 0 && flags == MAP_SHARED &&
        prot == (PROT_READ | PROT_WRITE) && length && length <= 1920 * 1080 * 4) {
        int saved = errno;
        if (immutable_frame(fd, length)) {
            flags = MAP_PRIVATE;
#ifdef KILN_INPUT_TEST
            fprintf(stderr, "private EGL frame %zu\n", length);
#endif
        }
        errno = saved;
    }
    return (void *)syscall(SYS_mmap, addr, length, prot, flags, fd, offset);
}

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

// Run the same session-bus action as a desktop shortcut. The browser
// supplies no path, command, arguments or environment to this operation.
extern void *g_bus_get_sync(int, void *, void **);
extern void *g_variant_new(const char *, ...);
extern void g_dbus_connection_call(void *, const char *, const char *, const char *,
                                   const char *, void *, const void *, int, int,
                                   void *, void (*)(void *,void *,void *), void *);
extern void *g_dbus_connection_call_finish(void *, void *, void **);
extern void g_variant_unref(void *);
extern void g_error_free(void *);
static int opening, profiling;
static int channel = -1;
static void trace_step(char step) {
    if (profiling && channel >= 0)
        send(channel, &step, 1, MSG_NOSIGNAL | MSG_DONTWAIT);
}
static void opened(void *bus, void *result, void *data) {
    (void)data;
    void *error = NULL;
    void *reply = g_dbus_connection_call_finish(bus, result, &error);
    trace_step(reply ? 'D' : 'E');
    opening = 0;
    if (reply) g_variant_unref(reply);
    if (error) {
        fputs("Nautilus ShowFolders failed on the session bus\n", stderr);
        g_error_free(error);
    }
}
static void open_files(void) {
    if (opening) return;
    trace_step('O');
    void *bus = g_bus_get_sync(2, NULL, NULL); // G_BUS_TYPE_SESSION
    if (!bus) {
        fputs("Nautilus session bus unavailable\n", stderr);
        return;
    }
    opening = 1;
    const char *uris[] = {"file:///home/ubuntu", NULL};
    trace_step('B');
    g_dbus_connection_call(bus, "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1",
                           "org.freedesktop.FileManager1", "ShowFolders",
                           g_variant_new("(^ass)", uris, ""), NULL, 0, 300000, NULL, opened, NULL);
    g_object_unref(bus);
}

static void forward(unsigned op, unsigned a, unsigned b) {
    int64_t t = g_get_monotonic_time();
    if (op == 5 && !a && !b) profiling = 1;
    if (op == 3 && b) trace_step('K');
    if (op == 4 && !a && !b) open_files();
    if (op == 1 && a < 16384 && b < 16384)
        clutter_virtual_input_device_notify_absolute_motion(pointer, t, a, b);
    if (op == 2 && a >= 1 && a <= 3 && b <= 1)
        clutter_virtual_input_device_notify_button(pointer, t, a, b);
    if (op == 2 && (a == 4 || a == 5) && b == 1)
        clutter_virtual_input_device_notify_discrete_scroll(pointer, t, a - 4, 1);
    if (op == 3 && a && a <= 0xffff && b <= 1)
        clutter_virtual_input_device_notify_keyval(keyboard, t, a, b);
}

// Report window lifecycle from Mutter, independently of process startup.
// Only a one-byte event goes back. Never forward window titles or paths.
extern void *meta_context_get_display(void *);
extern const char *meta_window_get_gtk_application_id(void *);
extern const char *meta_window_get_wm_class(void *);
extern unsigned long g_signal_connect_data(void *, const char *, void (*)(void),
                                            void *, void (*)(void *, void *), int);
static void window_event(char event) {
    fprintf(stderr, "Nautilus window %c\n", event);
    if (channel >= 0) send(channel, &event, 1, MSG_NOSIGNAL | MSG_DONTWAIT);
}
static void unmanaged(void *window, void *data) {
    (void)window; (void)data;
    window_event('-');
}
static void shown(void *window, void *data) {
    (void)data;
    const char *app = meta_window_get_gtk_application_id(window);
    const char *name = meta_window_get_wm_class(window);
#ifdef KILN_INPUT_TEST
    fprintf(stderr, "window mapped %s %s\n", app ? app : "-", name ? name : "-");
#endif
    if ((app && !strcmp(app, "org.gnome.Nautilus")) ||
        (name && (!strcmp(name, "org.gnome.Nautilus") || !strcasecmp(name, "nautilus")))) {
        g_signal_connect_data(window, "unmanaged", (void (*)(void))unmanaged, NULL, NULL, 0);
        window_event('+');
    }
}
static void created(void *display, void *window, void *data) {
    (void)display; (void)data;
    g_signal_connect_data(window, "shown", (void (*)(void))shown, NULL, NULL, 0);
}
// Keep partial LE u32 triples across callbacks. Yield to the GLib
// compositor loop between input batches.
static int receive(int fd, unsigned condition, void *data) {
    (void)condition;
    (void)data;
    static uint32_t msg[3];
    static size_t have;
    for (int i = 0; i < 64; i++) {
        ssize_t n = read(fd, (char *)msg + have, sizeof msg - have);
        if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 1;
        if (n <= 0) {
            channel = -1;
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
    channel = fd;
    void *display = meta_context_get_display(context);
    if (display) g_signal_connect_data(display, "window-created", (void (*)(void))created, NULL, NULL, 0);
    g_unix_fd_add(fd, 1 | 8 | 16, receive, NULL); // G_IO_IN | G_IO_ERR | G_IO_HUP
    fputs("GNOME canvas input ready\n", stderr);
    return 1;
}
