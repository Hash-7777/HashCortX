#!/bin/bash
# Installs a finished Mac download as a person would, with the mark a browser leaves on it, opens it and looks.
#     bash scripts/app-test/installed.sh <the .dmg> <arm64|x86_64> <folder for pictures>
set -u
dmg="$1" arch="$2" shots="$3" bad=0
say() { if [ "$1" = 0 ]; then echo "  ok    $2"; else echo "  FAIL  $2"; bad=$((bad + 1)); fi; }
mkdir -p "$shots"; sw_vers -productVersion; uname -m
at=$(hdiutil attach -nobrowse -readonly "$dmg" | grep -o '/Volumes/.*' | head -1); ls -la "$at"
[ -d "$at/HashCortx.app" ] && [ -L "$at/Applications" ]; say $? 'the disk holds the app and the way to Applications'
rm -rf /Applications/HashCortx.app; cp -R "$at/HashCortx.app" /Applications/; hdiutil detach -quiet "$at"
app=/Applications/HashCortx.app; plist="$app/Contents/Info.plist"; program="$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$plist")"
[ "$(lipo -archs "$program")" = "$arch" ]; say $? "it is made for this kind of Mac: $(lipo -archs "$program")"
version=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$plist"); [ "$version" = "$(node -p "require('./package.json').version")" ]; say $? "its version is $version"
least=$(/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' "$plist"); [ "$least" = "$(grep -oE '"minimumSystemVersion": "[0-9.]+"' src-tauri/tauri.conf.json | grep -oE '[0-9.]+')" ]; say $? "it says it needs macOS $least"
echo "        built for macOS $(vtool -show-build "$program" 2>/dev/null | awk '/minos|version/{print $2; exit}') and newer, $(du -sh "$app" | cut -f1), signature: $(codesign -dv "$app" 2>&1 | grep -E 'Signature|not signed' | head -1)"
xattr -w com.apple.quarantine '0081;00000000;Browser;' "$app"; xattr -cr "$app"; [ -z "$(xattr "$app")" ]; say $? 'the one command in the notes clears the mark a download carries'
open "$app"
cat > "$TMPDIR/windows.swift" <<'SWIFT'
import CoreGraphics
let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
for w in all where (w["kCGWindowOwnerName"] as? String)?.lowercased() == "hashcortx" {
  if let b = w["kCGWindowBounds"] as? [String: Double], let wide = b["Width"], let high = b["Height"], wide > 600 { print("\(Int(wide))x\(Int(high))") }
}
SWIFT
size=''; for _ in $(seq 1 40); do size=$(swift "$TMPDIR/windows.swift" 2>/dev/null | head -1); [ -n "$size" ] && break; sleep 1; done
[ -n "$size" ]; say $? "it opens its window: ${size:-none}"
sleep 8; screencapture -x "$shots/opened.png"
lit=$(node --input-type=module -e "import { lit } from '$PWD/scripts/app-test/picture.mjs'; import fs from 'node:fs'; console.log((100 * lit(fs.readFileSync('$shots/opened.png'))).toFixed(2))"); echo "        $lit% of the screen is lit"
pgrep -f "$program" > /dev/null; say $? 'it is still running'
osascript -e 'tell application "HashCortx" to quit' 2>/dev/null; for _ in $(seq 1 10); do pgrep -f "$program" > /dev/null || break; sleep 1; done
! pgrep -f "$program" > /dev/null; say $? 'it ends when it is told to quit'
if [ "$bad" = 0 ]; then echo 'all passed'; else echo "$bad FAILED"; fi; exit "$bad"
