"""Run with a completed live checkpoint, e.g. python3 verify.py v1."""

import sys
import threading
from concurrent.futures import ThreadPoolExecutor

from client import OpenCode


def main():
    version = sys.argv[1]
    barrier = threading.Barrier(2, timeout=90)

    def exercise(title):
        with OpenCode(version) as vm:
            if vm.sessions():
                raise RuntimeError("source contains user state")
            session = vm.create(title)
            barrier.wait()
            rows = vm.sessions()
            if len(rows) != 1 or rows[0]["id"] != session or rows[0]["title"] != title:
                raise RuntimeError("session isolation failed")
            print(title, vm.startup_ms, vm.memory_kib())
            return session

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(exercise, ["First project", "Second project"]))
    if results[0] == results[1]:
        raise RuntimeError("duplicate OpenCode ID")
    with OpenCode(version) as vm:
        if vm.sessions():
            raise RuntimeError("prior write survived in template")
    print("independent OpenCode sessions and pristine restart passed")


if __name__ == "__main__":
    main()
