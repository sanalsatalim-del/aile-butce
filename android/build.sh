#!/bin/bash
# Builds and signs the Android app: ./android/build.sh <version code> <version name> <keystore> <keystore password file> <out.apk>
# Linux, no Android SDK needed. Ubuntu packages: aapt apksigner zipalign dalvik-exchange; a JDK; npm ci done.
# ANDROID_JAR: org.robolectric:android-all:13-robolectric-9030017 from Maven Central (the framework to compile against; aapt can't read newer ones).
set -euo pipefail
cd "$(dirname "$0")/.."
code=$1 name=$2 key=$3 pass=$4 out=$5
: "${ANDROID_JAR:?}"
b=$(mktemp -d); trap 'rm -rf "$b"' EXIT
npx tsc
npx vite build
mkdir -p "$b/assets/www" "$b/classes" "$b/res" "$b/gen"
cp -r dist-phone/. "$b/assets/www/"
rm -f "$b"/assets/www/assets/*.woff # every WebView reads woff2
cp -r android/res/. "$b/res/"
cp public/icon-maskable-512.png "$b/res/drawable/icon.png"
aapt package -f -m -J "$b/gen" -M android/AndroidManifest.xml -S "$b/res" -I "$ANDROID_JAR" # R.java
javac -nowarn --release 8 -encoding UTF-8 -cp "$ANDROID_JAR" -d "$b/classes" $(find android/java "$b/gen" -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output="$b/classes.dex" "$b/classes"
aapt package -f -M android/AndroidManifest.xml -S "$b/res" -A "$b/assets" -I "$ANDROID_JAR" --version-code "$code" --version-name "$name" -F "$b/app.apk"
(cd "$b" && aapt add app.apk classes.dex >/dev/null)
zipalign -f 4 "$b/app.apk" "$b/aligned.apk"
apksigner sign --ks "$key" --ks-pass "file:$pass" --min-sdk-version 26 --out "$out" "$b/aligned.apk"
apksigner verify --min-sdk-version 26 --verbose "$out" | head -4
aapt dump badging "$out" | head -4
