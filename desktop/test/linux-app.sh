#!/bin/sh
# Opens an installed PMIS in a virtual display with an unlocked GNOME Keyring, and runs the app's self test.
#   linux-app.sh <program> <empty folder for HOME and results> [extra arguments]
set -eu
app=$1
home=$2
shift 2
mkdir -p "$home"
chmod 700 "$home"
exec dbus-run-session -- sh -c '
  export HOME="$1" XDG_RUNTIME_DIR="$1"
  app=$2
  shift 2
  printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  gnome-keyring-daemon --start --components=secrets >/dev/null
  xvfb-run -a -s "-screen 0 1400x900x24" timeout 600 "$app" --self-test="$HOME/out" "$@" && exit 0
  cat "$HOME/out/error.txt" "$HOME/out/result.json" 2>/dev/null
  tail -n 60 "$HOME"/.local/share/PMIS/logs/*.log "$HOME"/.local/share/PMIS/pgdata.log 2>/dev/null
  exit 1
' sh "$home" "$app" "$@"
