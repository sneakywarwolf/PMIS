#!/bin/sh
# test/ui.mjs for an installed Linux package, in a virtual display with an unlocked keyring.
#   linux-ui.sh <program or AppImage> <empty folder> [extra arguments]
set -eu
app=$1
folder=$2
shift 2
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$folder"
chmod 700 "$folder"
exec dbus-run-session -- sh -c '
  export HOME="$1" XDG_RUNTIME_DIR="$1"
  here=$2
  app=$3
  shift 3
  printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  gnome-keyring-daemon --start --components=secrets >/dev/null
  exec xvfb-run -a -s "-screen 0 1400x900x24" timeout -k 30 900 node "$here/ui.mjs" "$app" "$HOME" "$@"
' sh "$folder" "$here" "$app" "$@"
