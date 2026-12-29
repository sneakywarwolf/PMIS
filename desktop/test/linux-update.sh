#!/bin/sh
# Lets an installed PMIS update itself from a stand-in release server, in a virtual display with an unlocked keyring, and
# waits for the new version to start. PMIS_UPDATE_API comes from the caller; a .deb asks for root through pkexec.
#   linux-update.sh <program or AppImage> <empty folder for HOME> <version expected> [extra arguments]
set -eu
app=$1
home=$2
next=$3
shift 3
mkdir -p "$home"
chmod 700 "$home"
exec dbus-run-session -- sh -c '
  export HOME="$1" XDG_RUNTIME_DIR="$1"
  app=$2
  next=$3
  shift 3
  printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  gnome-keyring-daemon --start --components=secrets >/dev/null
  exec xvfb-run -a -s "-screen 0 1400x900x24" sh -c '\''
    data="$HOME/.local/share/PMIS"
    app=$0
    next=$1
    shift
    # Asks the main process (not its helpers) to quit, and waits for the database to stop with it.
    close_pmis() {
      for pid in $(pgrep -u "$(id -u)" -x pmis); do
        tr "\0" " " < /proc/$pid/cmdline 2>/dev/null | grep -q -- "--type=" || kill "$pid" 2>/dev/null || true
      done
      for n in $(seq 1 60); do pgrep -u "$(id -u)" -x postgres >/dev/null || return 0; sleep 1; done
      echo "The database did not stop when PMIS was closed"
      return 1
    }
    "$app" --apply-update "$@" > "$HOME/app.log" 2>&1 &
    for i in $(seq 1 120); do
      sleep 5
      [ -f "$data/update-error.txt" ] && break
      if [ "$(cat "$data/version" 2>/dev/null)" = "$next" ]; then
        ls "$data"/backups/* >/dev/null 2>&1 || { echo "No database backup was made before the upgrade"; break; }
        echo "Upgraded to $next and restarted, with a backup"
        close_pmis
        exit 0
      fi
    done
    echo "The app did not come back as version $next"
    # The error from the updater first and apart: the service logs are long.
    echo "--- update error"; head -n 20 "$data/update-error.txt" 2>/dev/null
    echo "--- app"; grep -v "bus\|NODE_OPTIONs\|safeStorage" "$HOME/app.log" 2>/dev/null | tail -n 30
    echo "--- services"; tail -q -n 10 "$data"/logs/*.log 2>/dev/null
    close_pmis || true
    exit 1
  '\'' "$app" "$next" "$@"
' sh "$home" "$app" "$next" "$@"
