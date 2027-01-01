// Snapshot workers start the existing vsock session service as Linux PID 1.
// The prompt is a broker readiness token. There is no interactive shell.
#define KILN_SESSION_READY
#define main sessiond_main
#include "../../sessions/agent.c"
#undef main

#include <dirent.h>
#include <limits.h>
#include <sys/mount.h>
#include <sys/stat.h>

static void fail(const char *what) {
    perror(what);
    _exit(1);
}

static void directory(const char *path, mode_t mode) {
    if (mkdir(path, mode) && errno != EEXIST) fail(path);
}

static void link_to(const char *target, const char *path) {
    if (symlink(target, path)) fail(path);
}

static void mount_fs(const char *source, const char *path, const char *type,
                     unsigned long flags, const char *options) {
    if (mount(source, path, type, flags, options)) fail(path);
}

static void read_line(const char *path, char *line, size_t capacity) {
    int fd = open(path, O_RDONLY);
    if (fd < 0) fail(path);
    ssize_t n = read(fd, line, capacity);
    if (n < 0) fail(path);
    if (!n || (size_t)n == capacity) { errno = EINVAL; fail(path); }
    close(fd);
    line[n] = 0;
    line[strcspn(line, "\r\n")] = 0;
}

static void write_text(const char *path, const char *text, int flags) {
    int fd = open(path, O_WRONLY | flags, 0644);
    if (fd < 0 || write(fd, text, strlen(text)) != (ssize_t)strlen(text) ||
        close(fd)) fail(path);
}

static void system_links(void) {
    char top[PATH_MAX];
    read_line("/toplevel", top, sizeof top);
    link_to(top, "/run/current-system");
    link_to("/run/current-system/sw/bin/sh", "/bin/sh");
    link_to("/run/current-system/sw/bin/env", "/usr/bin/env");
    if (access("/bin/sh", X_OK) || access("/usr/bin/env", X_OK)) fail(top);
    link_to("/run/current-system/etc", "/etc/static");
    DIR *etc = opendir("/etc/static");
    if (!etc) fail("/etc/static");
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(etc);
        if (!entry) {
            if (errno) fail("readdir");
            break;
        }
        if (entry->d_name[0] == '.') continue;
        char path[NAME_MAX + 16], target[NAME_MAX + 16];
        snprintf(path, sizeof path, "/etc/%s", entry->d_name);
        snprintf(target, sizeof target, "static/%s", entry->d_name);
        link_to(target, path);
    }
    closedir(etc);
    write_text("/etc/passwd", "root:x:0:0:root:/root:/bin/sh\n", O_CREAT | O_EXCL);
    write_text("/etc/group", "root:x:0:\n", O_CREAT | O_EXCL);
}

int main(void) {
    umask(0);
    directory("/dev", 0755);
    mount_fs("devtmpfs", "/dev", "devtmpfs", 0, NULL);
    int console = open("/dev/console", O_RDWR | O_NOCTTY);
    if (console < 0) fail("/dev/console");
    for (int i = 0; i < 3; ++i)
        if (dup2(console, i) < 0) fail("dup2");
    if (console > 2) close(console);

    const char *dirs[] = {
        "/proc", "/sys", "/run", "/dev/pts", "/etc", "/var", "/nix",
        "/nix/base", "/nix/apps", "/nix/store", "/snapshot", NULL
    };
    for (int i = 0; dirs[i]; ++i) directory(dirs[i], 0755);
    directory("/tmp", 01777);
    directory("/dev/shm", 01777);
    directory("/root", 0700);
    directory("/work", 0700);
    umask(0022);
    mount_fs("proc", "/proc", "proc", 0, NULL);
    mount_fs("sysfs", "/sys", "sysfs", 0, NULL);
    mount_fs("devpts", "/dev/pts", "devpts", 0, NULL);
    link_to("/proc/self/fd", "/dev/fd");
    link_to("/bin/busybox", "/run/busybox");
    link_to("/usr/bin/a64", "/run/kiln-elf");
    mount_fs("binfmt_misc", "/proc/sys/fs/binfmt_misc", "binfmt_misc", 0, NULL);
    write_text("/proc/sys/fs/binfmt_misc/register",
        ":aarch64:M::\\x7fELF\\x02\\x01\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\xb7\\x00:"
        "\\xff\\xff\\xff\\xff\\xff\\xff\\xff\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\xff\\xff:"
        "/run/kiln-elf:PO\n", 0);

    const unsigned long ro = MS_RDONLY | MS_NODEV | MS_NOSUID;
    mount_fs("/dev/vda", "/nix/base", "erofs", ro, NULL);
    mount_fs("/dev/vdb", "/nix/apps", "erofs", ro, NULL);
    mount_fs("overlay", "/nix/store", "overlay", ro, "lowerdir=/nix/base:/nix/apps");
    mount_fs("/dev/vdc", "/snapshot", "erofs", ro, NULL);
    struct stat st;
    if (stat("/snapshot/app", &st)) fail("/snapshot/app");
    if (!S_ISREG(st.st_mode)) { errno = EINVAL; fail("/snapshot/app"); }
    system_links();

    char cmdline[4096];
    read_line("/proc/cmdline", cmdline, sizeof cmdline);
    int late = 0;
    for (char *arg = strtok(cmdline, " "); arg; arg = strtok(NULL, " "))
        if (!strcmp(arg, "kiln.late=1")) late = 1;
    if (late) link_to("/attach", "/run/attach");
    else if (chdir("/work")) fail("/work");
    if (setenv("PATH", "/nix/store/.kiln-bin:/run/current-system/sw/bin:"
                       "/run/current-system/sw/sbin:/bin:/usr/bin:/run", 1) ||
        setenv("HOME", "/root", 1) || setenv("USER", "root", 1) ||
        setenv("SHELL", "/bin/sh", 1) || setenv("TERM", "xterm", 1) ||
        setenv("KILN_PRIVATE_FILE_MAP", "1", 1) || setenv("PS1", "kiln# ", 1))
        fail("setenv");
    return sessiond_main();
}
