#!/bin/bash
# Replace this user's Mycellios.app with the verified disk image and reopen it,
# like the Windows update. Desktop has already checked the
# image's size and SHA-256 against the official catalog and stays open until
# this helper acknowledges. Never touches quarantine, Gatekeeper or the profile.
# Usage: manual-update-macos.sh <job> <old-pid> <dmg> <bundle> <version> <bundle-id>
set -u
job=$1 old_pid=$2 dmg=$3 bundle=$4 version=$5 bundle_id=$6
mount="$job/mount"
previous="$bundle.previous"
staging="" staged=""
mounted=0 swapped=0 committed=0

progress() { printf '{"phase":"%s"}\n' "$1" > "$job/progress.json.tmp" && mv -f "$job/progress.json.tmp" "$job/progress.json"; }
result() { printf '%s\n' "$1" > "$job/result.json.tmp" && mv -f "$job/result.json.tmp" "$job/result.json"; }
cleanup() {
  if [ "$mounted" = 1 ]; then /usr/bin/hdiutil detach "$mount" -quiet || /usr/bin/hdiutil detach "$mount" -force -quiet; fi
  if [ -n "$staging" ]; then rm -rf "$staging"; fi
}
fail() {
  # Put the previous app back if it was already moved aside, then reopen it so the
  # owner is never left without Mycellios.
  if [ "$swapped" = 1 ] && [ -d "$previous" ]; then rm -rf "$bundle" && mv "$previous" "$bundle"; fi
  cleanup
  result "{\"installed\":false,\"phase\":\"$phase\",\"error\":\"$1\"}"
  if [ "$committed" = 1 ] && ! kill -0 "$old_pid" 2>/dev/null; then /usr/bin/open "$bundle"; fi
  exit 1
}

phase=preflight
case "$bundle" in /*.app) ;; *) fail "Invalid application path" ;; esac
case "$bundle" in */AppTranslocation/*) fail "Translocated application" ;; esac
[ -f "$dmg" ] || fail "Missing disk image"
[ -d "$bundle" ] || fail "Missing installed application"
[ ! -e "$previous" ] || fail "A previous app backup needs recovery"

# Prepare the verified app on the installation volume while Desktop is still open.
phase=verifying
progress verifying
staging=$(/usr/bin/mktemp -d "${bundle}.updating.XXXXXXXX") || fail "Could not prepare the update directory"
staged="$staging/$(basename "$bundle")"
mkdir -p "$mount" || fail "Could not prepare the disk image"
/usr/bin/hdiutil attach "$dmg" -nobrowse -readonly -noautoopen -mountpoint "$mount" -quiet || fail "Could not open the disk image"
mounted=1
source_app=""
for candidate in "$mount"/*.app; do
  [ -d "$candidate" ] || continue
  [ -z "$source_app" ] || fail "The disk image contains more than one app"
  source_app=$candidate
done
[ -n "$source_app" ] || fail "The disk image contains no app"
info="$source_app/Contents/Info.plist"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info" 2>/dev/null)" = "$bundle_id" ] || fail "The disk image holds another app"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info" 2>/dev/null)" = "$version" ] || fail "The disk image holds another version"
# Ad-hoc integrity of every nested binary; this is not notarization.
/usr/bin/codesign --verify --deep --strict "$source_app" 2>/dev/null || fail "The app signature is invalid"
[ ! -e "$job/cancel.json" ] || fail "The update was cancelled"
/usr/bin/ditto "$source_app" "$staged" || fail "Could not copy the new app"
/usr/bin/hdiutil detach "$mount" -quiet || /usr/bin/hdiutil detach "$mount" -force -quiet || fail "Could not eject the disk image"
mounted=0
/usr/bin/codesign --verify --deep --strict "$staged" 2>/dev/null || fail "The copied app signature is invalid"
[ ! -e "$job/cancel.json" ] || fail "The update was cancelled"

phase=waiting-for-app
progress waiting-for-app
for _ in $(seq 1 1200); do
  [ ! -e "$job/cancel.json" ] || fail "The update was cancelled"
  if [ "$(cat "$job/commit.json" 2>/dev/null)" = '{"approved":true}' ]; then committed=1; fi
  kill -0 "$old_pid" 2>/dev/null || break
  sleep 0.25
done
kill -0 "$old_pid" 2>/dev/null && fail "The previous app has not finished saving"
[ "$committed" = 1 ] || fail "The native install request was not committed"
[ ! -e "$job/cancel.json" ] || fail "The update was cancelled"
[ ! -e "$previous" ] || fail "A previous app backup needs recovery"
phase=installing
progress installing
mv "$bundle" "$previous" || fail "Could not move the previous app"
swapped=1
mv "$staged" "$bundle" || fail "Could not place the new app"

phase=reopening
progress reopening
# LaunchServices accepting the request does not mean Desktop actually started.
# Wait for this exact job's acknowledgement after Desktop loads its window.
/usr/bin/open -n -W "$bundle" --args "--manual-update-job=$(basename "$job")" &
opener=$!
for _ in $(seq 1 480); do
  if [ -s "$job/launch.json" ]; then
    launched_version=$(/usr/bin/plutil -extract version raw -o - "$job/launch.json" 2>/dev/null)
    launched_pid=$(/usr/bin/plutil -extract pid raw -o - "$job/launch.json" 2>/dev/null)
    case "$launched_pid" in ''|*[!0-9]*) ;; *)
      if [ "$launched_version" = "$version" ] && kill -0 "$launched_pid" 2>/dev/null; then
        kill "$opener" 2>/dev/null || true
        swapped=0
        rm -rf "$previous"
        cleanup
        result "{\"installed\":true,\"version\":\"$version\",\"reopened\":true}"
        exit 0
      fi
      ;;
    esac
  fi
  kill -0 "$opener" 2>/dev/null || fail "The new app exited before confirming startup"
  sleep 0.25
done
# A live app can still be recovering its workspace. Keep the previous bundle
# and the receipt rather than replacing files under the running process.
kill "$opener" 2>/dev/null || true
swapped=0
cleanup
result "{\"installed\":true,\"version\":\"$version\",\"reopened\":false,\"phase\":\"reopening\",\"error\":\"Desktop did not confirm startup\"}"
exit 1
