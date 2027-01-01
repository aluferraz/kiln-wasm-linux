#!/usr/bin/env python3
"""Measure complete HTTP calls on fresh Linux workers, including guest disposal."""
import concurrent.futures
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import statistics
import subprocess
import tempfile
import time
import uuid

secret = secrets.token_hex(32)
host = "site.example"
busy = "/run/busybox"
functions = {
    "boot": {"workspace":"temporary", "argv":[busy,"cat","/proc/sys/kernel/random/boot_id"]},
    "echo": {"workspace":"temporary", "argv":[busy,"cat"]},
    "count": {"workspace":"state","argv":[busy,"sh","-ec","n=0; if test -s state; then read -r n <state; fi; echo $((n+1)) >state; echo $((n+1))"]},
    "fail": {"workspace":"state","argv":[busy,"sh","-c","echo 200 >state; echo failure >&2; exit 23"]},
    "write":[busy,"sh","-ec","/run/busybox cat >file"],
    "read":{"workspace":"readonly","argv":[busy,"cat","file"]},
    "python":{"workspace":"temporary","argv":["python3","-c","import sys; print(int(sys.stdin.read())*2)"]},
    "slow":{"workspace":"temporary","argv":[busy,"sleep","20"]},
    "flood":{"workspace":"temporary","argv":[busy,"yes"]},
}
with socket.socket() as s:
    s.bind(("127.0.0.1",0))
    port = s.getsockname()[1]

def request(name=None, user="one", data="", status=200, headers=None):
    h = {"Host":host,"X-Kiln-User":user,"X-Kiln-Gateway":secret,"Content-Type":"application/json"}
    h.update(headers or {})
    c = http.client.HTTPConnection("127.0.0.1",port,timeout=20)
    start = time.monotonic()
    try:
        if name:
            c.request("POST","/invoke",json.dumps({"function":name,"stdin":data}),h)
        else:
            c.request("GET","/pool",headers=h)
        response = c.getresponse()
        raw = response.read()
        elapsed = round((time.monotonic()-start)*1000,2)
        assert response.status==status,(name,response.status,raw[:200])
        if status==200:
            result = json.loads(raw)
            result["httpMs"]=elapsed
            return result
    finally:
        c.close()

def ready():
    end=time.monotonic()+30
    while time.monotonic()<end:
        try:
            if request()["warm"]: return
        except ConnectionError:
            pass
        time.sleep(.03)
    raise TimeoutError("no warm guest")

def test():
    ready()
    request("echo",status=403,headers={"X-Kiln-Gateway":"wrong"})
    request("echo",status=403,headers={"Origin":"https://other.example"})
    request("unknown",status=400)
    assert request("echo",data="hello\x00world")["stdout"]=="hello\x00world"
    ids=set()
    measurements={}
    for name in ("boot","count"):
        times=[]
        for i in range(10):
            ready()
            result=request(name)
            assert result["warm"] and result["exitCode"]==0
            if name=="boot": ids.add(uuid.UUID(result["stdout"].strip()))
            else: assert int(result["stdout"])==i+1
            times.append(result["httpMs"])
        measurements[name]={"medianMs":statistics.median(times),"httpMs":times,"lastRss":result["workerRssBytes"]}
    assert len(ids)==10
    assert request("count","two")["stdout"]=="1\n"
    failed=request("fail")
    assert failed["exitCode"]==23 and failed["stderr"]=="failure\n"
    assert request("count")["stdout"]=="11\n"
    for user in ("one","two"):
        assert request("write",user,user)["exitCode"]==0
    for user in ("one","two"):
        ready()
        r=request("read",user)
        assert r["stdout"]==user
        measurements["diskReadMs"]=r["httpMs"]
    ready()
    result=request("python",data="21")
    assert result["stdout"]=="42\n",result
    measurements["pythonMs"]=result["httpMs"]
    measurements["pythonRss"]=result["workerRssBytes"]
    request("flood",status=502)
    ready()
    with concurrent.futures.ThreadPoolExecutor() as pool:
        slow=pool.submit(request,"slow",status=504)
        time.sleep(.1)
        request("echo",status=429)
        second=request("echo","two",data="ok")
        assert second["stdout"]=="ok"
        slow.result()
    assert request("count")["stdout"]=="12\n"
    return measurements

with tempfile.TemporaryDirectory() as d:
    registry=Path(d)/"functions.json"
    registry.write_text(json.dumps(functions))
    env=dict(os.environ,KILN_STATE=str(Path(d)/"state"),PORT=str(port),KILN_ORIGIN="https://"+host,
             KILN_ENGINE="task",KILN_FUNCTIONS=str(registry),KILN_GATEWAY_SECRET=secret,
             KILN_WARM="1",KILN_CAPACITY="2",KILN_PERSIST="1",KILN_TIMEOUT_MS="4000")
    for warm in ("1","0","limited"):
        env["KILN_WARM"]="1" if warm=="limited" else warm
        if warm=="limited":
            env["KILN_TASK_RSS_MIB"]="64"
        p=subprocess.Popen([os.environ.get("KILN_TEST_BIN","build/pool/target/release/kiln-broker")],env=env,stdout=subprocess.DEVNULL)
        try:
            if warm=="1":
                report=test()
            elif warm=="limited":
                ready()
                request("slow",status=503)
                report["rssRejected"]=True
            else:
                for _ in range(100):
                    try:
                        request()
                        break
                    except ConnectionError:
                        time.sleep(.05)
                r=request("count")
                assert not r["warm"] and r["stdout"]=="13\n"
                report["coldRestartMs"]=r["httpMs"]
        finally:
            p.terminate()
            p.wait(timeout=20)
    print(json.dumps(report,indent=2))
