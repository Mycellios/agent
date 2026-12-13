#!/bin/sh
# Invoked through the native macOS administrator prompt after explicit pairing.
# With --resume (repair) this Mac keeps its runtime identity but lost the program or its
# launchd daemon: reinstall the verified PKG and resume that same identity, never another.
set -eu
[ "$(id -u)" -eq 0 ] || exit 77
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || exit 26
[ "$#" -eq 3 ] || [ "$#" -eq 4 ] || exit 64
pkg=$1
expected=$2
grant=$3
resume=0
if [ "$#" -eq 4 ]; then [ "$4" = --resume ] || exit 64; resume=1; fi
case "$expected" in *[!a-f0-9]*|'') exit 65;; esac
[ "${#expected}" -eq 64 ] || exit 65
[ -f "$pkg" ] && [ ! -L "$pkg" ] && [ -f "$grant" ] && [ ! -L "$grant" ] || exit 66
[ "$(wc -c < "$grant")" -le 4096 ] || exit 66
# Desktop reads this content-free code beside its pairing file when setup fails. It is
# written only as a new regular file, never through an existing path or link.
report() {
  result="$grant.result"
  [ ! -e "$result" ] && [ ! -L "$result" ] || return 0
  (set -C; printf '%s\n' "$1" > "$result") 2>/dev/null || true
}
# Desktop shows the current stage from this content-free file beside its pairing file. Each
# write is a new file (noclobber) renamed into place, so an existing file or link is replaced.
progress="$grant.progress"
stage() {
  temporary="$progress.$$.$1.tmp"
  (umask 022; set -C; printf '{"schema":"mycellios-desktop-setup-progress/1","stage":"%s"}\n' "$1" > "$temporary") 2>/dev/null &&
    /bin/mv -f "$temporary" "$progress" 2>/dev/null || /bin/rm -f "$temporary" 2>/dev/null || true
}
# Publishes the public node ID while still elevated, so a setup that stops after creating
# the identity never needs a second prompt just to read it.
describe() {
  script_root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
  /bin/sh "$script_root/describe-runtime-macos.sh"
}
root='/Library/Application Support/Mycellios/Product'
data='/Library/Application Support/Mycellios'
config="$data/Configuration/node.json"
# Root-owned global lock: concurrent installers never create a second identity.
lock='/var/run/io.mycellios.desktop-install.lock'
/usr/bin/shlock -p "$$" -f "$lock" || exit 23
trap '/bin/rm -f "$lock"' EXIT HUP INT TERM
# A fresh install never replaces an identity; a repair requires the existing one.
if [ "$resume" -eq 1 ]; then
  [ -f "$config" ] && [ ! -L "$config" ] || exit 29
else
  [ ! -e "$config" ] && [ ! -L "$config" ] || exit 22
fi
stage verifying
actual=$(/usr/bin/shasum -a 256 "$pkg")
[ "${actual%% *}" = "$expected" ] || exit 25
# Reuse an already installed runtime. Desktop does not downgrade it.
if [ ! -x "$root/bin/node" ] || [ ! -f "$root/app/node/install-main.js" ]; then
  stage installing-runtime
  /usr/sbin/installer -pkg "$pkg" -target / >/dev/null || { report pkg_install_failed; exit 30; }
fi
[ -x "$root/bin/node" ] && [ -f "$root/app/node/install-main.js" ] || { report runtime_incomplete_after_pkg; exit 26; }
if [ "$resume" -eq 1 ]; then
  # The installer checks that the retained configuration, worker and identity match this
  # installation and fails without changing them otherwise. An identity that already
  # redeemed its pairing restarts with that identity; only an unredeemed one (or an
  # interrupted bootstrap) takes the fresh pairing.
  if [ -e "$data/Configuration/enrollment.json" ] || [ -e "$data/State/bootstrap-progress.json" ]; then
    output=$("$root/bin/node" "$root/app/node/install-main.js" --install-root "$root" --resume-installed --enrollment "$grant" --progress "$progress" 2>&1) || code=$?
  else
    output=$("$root/bin/node" "$root/app/node/install-main.js" --install-root "$root" --resume-installed --progress "$progress" 2>&1) || code=$?
  fi
else
  [ ! -e "$config" ] && [ ! -L "$config" ] || exit 22
  output=$("$root/bin/node" "$root/app/node/install-main.js" --install-root "$root" --enrollment "$grant" --progress "$progress" 2>&1) || code=$?
fi
if [ "${code:-0}" -ne 0 ]; then
  # Only the installer's fixed error code (never paths or content) is handed back to Desktop.
  reason=$(printf '%s\n' "$output" | /usr/bin/grep -Eo 'node_install_[a-z0-9_]+(:[A-Za-z0-9_]+)?' | /usr/bin/head -n 1 || true)
  report "${reason:-install_main_exit_$code}"
  # An identity created before the failure stays readable without another prompt.
  if [ -f "$config" ]; then describe >/dev/null 2>&1 || true; fi
  exit "$code"
fi
[ -f "$config" ] || exit 27
stage finishing
/bin/launchctl print system/io.mycellios.node >/dev/null || { report service_not_loaded; describe >/dev/null 2>&1 || true; exit 28; }
describe
