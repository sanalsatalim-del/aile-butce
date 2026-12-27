#!/bin/bash
# ChatGpt.java against a stand-in for OpenAI. ANDROID_JAR as in android/build.sh (it has org.json).
set -euo pipefail
cd "$(dirname "$0")/.."
b=$(mktemp -d); trap 'rm -rf "$b"' EXIT
# only org.json from the Android jar: its java.* would clash with the JDK
(cd "$b" && unzip -q "$ANDROID_JAR" 'org/json/*')
javac -nowarn -encoding UTF-8 -cp "$b" -d "$b" java/com/ailebutce/telefon/ChatGpt.java test/ChatGptTest.java
java -cp "$b" com.ailebutce.telefon.ChatGptTest
