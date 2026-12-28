// Appended to musl's src/process/fork.c in the private translator build.
// Wasm clone resumes at a new entry point, so fork's post-copy work has
// to run on both sides of a continuation. clone itself blocks signals,
// restores the caller's Wasm TLS base and runs __post_Fork (including
// set_tid_address, single-thread list and libc.need_locks repair).
extern int clone(int (*)(void *), void *, int, void *, ...);
hidden void __kiln_map_atfork(int);
struct kiln_start {
	int (*entry)(void *);
	void *arg;
	pthread_t next;
};

static void kiln_finish(int child, pthread_t next)
{
	if (child) {
		for (pthread_t td = next; td != __pthread_self(); td = td->next)
			td->tid = -1;
		if (__vmlock_lockptr) {
			__vmlock_lockptr[0] = 0;
			__vmlock_lockptr[1] = 0;
		}
	}
	__kiln_map_atfork(child);
	__malloc_atfork(child);
	for (int i = 0; i < sizeof atfork_locks / sizeof *atfork_locks; i++) {
		if (!*atfork_locks[i]) continue;
		if (child) **atfork_locks[i] = 0;
		else UNLOCK(*atfork_locks[i]);
	}
	__tl_unlock();
	__release_ptc();
}

static int kiln_child(void *p)
{
	struct kiln_start start = *(struct kiln_start *)p;
	kiln_finish(1, start.next);
	return start.entry(start.arg);
}

int kiln_clone(int (*entry)(void *), void *stack, int flags, void *arg, int *ptid)
{
	// A detached Wasm pthread frees its stack under the thread-list
	// lock. Take it before mallocng, then the Wasm free-extent lock.
	__inhibit_ptc();
	__tl_lock();
	for (int i = 0; i < sizeof atfork_locks / sizeof *atfork_locks; i++)
		if (*atfork_locks[i]) LOCK(*atfork_locks[i]);
	__malloc_atfork(-1);
	__kiln_map_atfork(-1);
	struct kiln_start start = {entry, arg, __pthread_self()->next};
	int ret = clone(kiln_child, stack, flags, &start, ptid);
	int saved = errno;
	kiln_finish(0, start.next);
	errno = saved;
	return ret;
}
