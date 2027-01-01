"""A sample handler with initialized state, no secrets and no external handles."""
import json
import os
import time

def before_snapshot():
    # Public generation marker. The template must never contain user data.
    return os.urandom(16).hex()

def after_restore():
    return os.urandom(16).hex()

template = before_snapshot()
request = json.load(__import__('sys').stdin)
nonce = after_restore()
memory = bytearray(min(32, max(0, int(request.get("mib", 0)))) << 20)
for i in range(0,len(memory),4096):
    memory[i] = 1
time.sleep(min(2, max(0, int(request.get("hold_ms", 0))) / 1000))
print(json.dumps(dict(value=request["value"]*2, template=template, nonce=nonce)))
# This invocation owns the whole VM. Finish the response without running
# CPython's module destruction and finalizer pass for this stateless demo.
__import__("sys").stdout.flush()
os._exit(0)
