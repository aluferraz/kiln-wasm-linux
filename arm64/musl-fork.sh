#!/bin/sh
set -eu
cd /musl
cat /kiln-fork.c >> src/process/fork.c
cat >> src/malloc/mallocng/wasm32/map.c <<'SRC'

hidden void __kiln_map_atfork(int who)
{
	if (who < 0) LOCK(lock);
	else if (who) lock[0] = 0;
	else UNLOCK(lock);
}
SRC
make -j8 && make install-libs
