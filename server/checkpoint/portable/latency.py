"""Measure fresh host launch through post-restore HTTP 200, with no pool."""
import argparse
import json
import math
import statistics

from client import restore


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--runs",type=int,default=20)
    n=parser.parse_args().runs
    if not 1<=n<=1000:
        parser.error("--runs must be between 1 and 1000")
    samples=[]
    for _ in range(n):
        with restore() as vm:
            assert vm.vm.poll() is None
            samples.append(vm.ready_ms)
        if vm.vm.poll() is None:
            raise RuntimeError("host survived disposal")
    print(json.dumps({
        "runs":len(samples),"warmPool":0,"http200Ms":samples,
        "medianMs":statistics.median(samples),
        "p95Ms":sorted(samples)[math.ceil(.95*n)-1],
        "under500":sum(x<500 for x in samples),
    },indent=2))


if __name__=="__main__":
    main()
