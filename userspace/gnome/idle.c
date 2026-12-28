// Nautilus is a single-instance GApplication. Retain its already compiled
// process briefly after the last window closes. Explicit Quit still wins.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>

extern void g_application_set_inactivity_timeout(void *, unsigned);

extern void g_application_hold(void *);
extern void g_application_release(void *);
extern unsigned g_timeout_add_seconds(unsigned, int (*)(void *), void *);
extern int g_source_remove(unsigned);

static unsigned warm_timer;
static int release_warm_start(void *app) {
    warm_timer = 0;
    g_application_release(app);
    return 0;
}

int g_application_run(void *app, int argc, char **argv) {
    int (*run)(void *, int, char **) = dlsym(RTLD_NEXT, "g_application_run");
    if (!run) return 1;
    unsetenv("LD_PRELOAD");
    g_application_set_inactivity_timeout(app, 300000);
    // A service with no windows normally times out before the shell is
    // ready. Bound the initial hold too, even if Files is never opened.
    g_application_hold(app);
    warm_timer = g_timeout_add_seconds(300, release_warm_start, app);
    int status = run(app, argc, argv);
    if (warm_timer) {
        g_source_remove(warm_timer);
        release_warm_start(app);
    }
    return status;
}
