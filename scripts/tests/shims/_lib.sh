# Shared by the fake tools. State lives in files under $SHIM_STATE; every call is logged to calls.log.
S=${SHIM_STATE:?SHIM_STATE is not set: the fake tools only run inside scripts/tests/run-tests.sh}
log_call() { printf '%s %s\n' "$(basename "$0")" "$*" >>"$S/calls.log"; }
alive_port() { [ -f "$S/port.$1" ] && kill -0 "$(cat "$S/port.$1")" 2>/dev/null; }
# serve <port> <name>: pretends to be a server on that port until it gets TERM
serve() {
  echo $$ >"$S/port.$1"
  echo "$PWD" >"$S/cwd.$$"
  echo "$2" >"$S/name.$$"
  echo "fake $2 listening on 127.0.0.1:$1"
  trap 'kill $c 2>/dev/null; rm -f "$S/port.$1"; exit 0' TERM
  sleep 600 &
  c=$!
  wait $c
  rm -f "$S/port.$1"
}
