#!/bin/sh
# Inside a clean Debian container: install the .deb (apt resolves its dependencies), run the report scenario on the installed
# files and open the app, both as an ordinary user. /work is the desktop folder.
#   debian.sh <file.deb> <artifacts.json>
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq "$1" gnome-keyring dbus-x11 xvfb xauth >/dev/null
useradd -m tester
out=/tmp/$(basename "$2")
su tester -c "/opt/PMIS/resources/pmis/node /work/test/installed.mjs /opt/PMIS/resources/pmis $out"
cp "$out" "$2"
# A container has no user namespaces for Chromium's sandbox; the Ubuntu job runs the app with the sandbox on.
su tester -c "sh /work/test/linux-app.sh /opt/PMIS/pmis /tmp/tester-app --no-sandbox"
su tester -c "PATH=/opt/PMIS/resources/pmis:\$PATH sh /work/test/linux-ui.sh /opt/PMIS/pmis /tmp/tester-ui --no-sandbox"
