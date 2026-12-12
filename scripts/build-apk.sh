#!/usr/bin/env bash
# Собирает debug APK из командной строки.
# Требуется JDK 17 и Android SDK (platform 35, build-tools 35.0.0).
set -euo pipefail
cd "$(dirname "$0")/../android"

# Если JDK указан через JAVA_HOME, добавляем его в PATH.
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then
  export PATH="$JAVA_HOME/bin:$PATH"
fi

if ! command -v java >/dev/null 2>&1; then
  echo "Ошибка: не найдена Java. Установите JDK 17 и добавьте его в PATH" >&2
  echo "или задайте JAVA_HOME. Проще всего открыть каталог android/ в Android Studio." >&2
  exit 1
fi

if [ -z "${ANDROID_HOME:-}" ] && [ -z "${ANDROID_SDK_ROOT:-}" ] && [ ! -f local.properties ]; then
  echo "Ошибка: не найден Android SDK." >&2
  echo "Задайте ANDROID_HOME или создайте android/local.properties со строкой:" >&2
  echo "  sdk.dir=/путь/к/Android/Sdk" >&2
  exit 1
fi

./gradlew assembleDebug

APK="app/build/outputs/apk/debug/app-debug.apk"
if [ -f "$APK" ]; then
  echo
  echo "Готово: android/$APK"
  echo "Установка на подключённый телефон: adb install -r android/$APK"
fi
