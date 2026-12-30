// Shared by the two Linux compositors. For AArch64 libc only.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/syscall.h>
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
