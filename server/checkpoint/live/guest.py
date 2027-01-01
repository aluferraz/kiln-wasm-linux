"""Console input for one offline OpenCode service and its restored guests.

Parse complete OC_* lines after removing carriage returns. The terminal echoes
the commands themselves. Completion markers only appear after shell expansion.
"""

import re

START = r"""
set +x
PS1= PS2=
umask 077
b=/run/busybox
token() { $b hexdump -n 16 -v -e '16/1 "%02x"' /dev/urandom; }
generation=$(token)
[ "${#generation}" = 32 ] || exit 1
nonce=$($b dd if=/dev/urandom bs=32 count=1 2>/dev/null | $b base64)
[ "${#nonce}" = 44 ] || exit 1
$b mkfifo /run/oc-in || exit 1
exec 3<>/run/oc-in
OPENCODE_PASSWORD="$nonce" OPENCODE_SERVER_PASSWORD="$nonce" opencode serve --stdio --hostname 127.0.0.1 --port 0 <&3 3>&- >/run/oc-ready 2>/run/oc-err &
pid=$!
while ! [ -s /run/oc-ready ]; do kill -0 "$pid" || exit 1; $b sleep 1; done
port=$($b sed -n 's/^{"url":"http:\/\/127\.0\.0\.1:\([0-9]*\)"}$/\1/p' /run/oc-ready)
case "$port" in *[!0-9]*|'') exit 1 ;; esac
[ "$port" -gt 0 ] && [ "$port" -le 65535 ] || exit 1
url=http://127.0.0.1:$port/api/info
health() {
  printf 'user = "opencode:%s"\n' "$nonce" | /run/curl -q --config - --noproxy '*' --max-time 180 -sS -o /dev/null -w 'OC_AUTH=%{http_code}\n' "$url"
}
identity() {
  kill -0 "$pid" || exit 1
  set -- /proc/$pid/task/*
  [ -d "$1" ] || exit 1
  echo OC_PID=$pid
  echo OC_THREADS=$#
  echo OC_GENERATION=$generation
}
branch() {
  marker=/tmp/oc-branch
  before=absent
  if [ -f "$marker" ]; then read -r before <"$marker" || exit 1; fi
  printf '%s\n' "$1" >"$marker" || exit 1
  read -r after <"$marker" || exit 1
  echo OC_BEFORE=$before
  echo OC_AFTER=$after
  fresh=$(token)
  [ "${#fresh}" = 32 ] || exit 1
  echo OC_RANDOM=$fresh
  identity
  health || exit 1
  echo OC_PROBE$((20+22))
}
api() {
  printf 'user = "opencode:%s"\n' "$nonce" | /run/curl -q --config - --noproxy '*' --max-time 60 -fsS "$@" "http://127.0.0.1:$port/api/session"
}
sessions() {
  echo LIST_BEGIN
  api || exit 1
  echo
  echo LIST_END
}
create() {
  echo CREATE_BEGIN
  api -H 'Content-Type: application/json' -d "{\"title\":\"$1\"}" || exit 1
  echo
  echo CREATE_END
}
echo OC_PORT=$port
sessions
health || exit 1
/run/curl -q --noproxy '*' --max-time 30 -sS -o /dev/null -w 'OC_UNAUTH=%{http_code}\n' "$url" || exit 1
# Allow initialization timers to run, then exercise the exact authenticated
# route again before freezing. There are no user sessions at publication.
$b sleep 6
health || exit 1
health || exit 1
health || exit 1
identity
resume() {
echo OC_CHECK$((20+22))
read -r seed label
printf '%s' "$seed" | $b base64 -d | /run/seed || exit 1
unset seed
echo OC_SEEDED
branch "$label"
}
resume
"""


def probe(label: str) -> str:
    """Read the prior marker, replace it, and check the same live server."""
    if not isinstance(label, str) or not re.fullmatch(r"[A-Za-z0-9]{1,64}", label):
        raise ValueError("Expected 1 to 64 ASCII letters or digits")
    return f"branch {label}\n"
