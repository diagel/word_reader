#!/usr/bin/env bash
# Собирает debug APK из командной строки.
# Требуется JDK 17 и Android SDK (platform 35, build-tools 35.0.0).
set -euo pipefail
cd "$(dirname "$0")/../android"

find_java() {
  # 1. Уже заданный JAVA_HOME
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then
    return 0
  fi
  # 2. Кандидаты в стандартных и пользовательских расположениях (ищем JDK 17+)
  local candidates=(
    "$HOME/.cache/rsvp-android/jdk-17"
    "$HOME/.cache/rsvp-android/"jdk-17*
    /usr/lib/jvm/java-17-openjdk-*
    /usr/lib/jvm/java-17-*
    /usr/lib/jvm/*17*
    /usr/lib/jvm/*
    /opt/java/*
    "$HOME/.sdkman/candidates/java/"17*
    "$HOME/.jdks/"*17*
    "$HOME/Library/Java/JavaVirtualMachines/"*17*/Contents/Home
  )
  local c
  for c in "${candidates[@]}"; do
    if [ -x "$c/bin/java" ]; then
      export JAVA_HOME="$c"
      return 0
    fi
  done
  # 3. java просто в PATH
  if command -v java >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

if find_java; then
  export PATH="$JAVA_HOME/bin:$PATH"
else
  echo "Ошибка: не найдена Java. Установите JDK 17 и добавьте его в PATH" >&2
  echo "или задайте JAVA_HOME. Проще всего открыть каталог android/ в Android Studio." >&2
  exit 1
fi

# Проверка версии Java: Gradle требует JDK 17+
JAVA_MAJOR=$(java -version 2>&1 | head -1 | sed -E 's/.*"([0-9]+).*/\1/')
if [ "$JAVA_MAJOR" -lt 17 ] 2>/dev/null; then
  echo "Предупреждение: найден JDK $JAVA_MAJOR, а требуется JDK 17 или новее." >&2
  echo "JAVA_HOME=$JAVA_HOME" >&2
fi

find_sdk() {
  if [ -n "${ANDROID_HOME:-}" ] && [ -d "$ANDROID_HOME" ]; then
    return 0
  fi
  if [ -n "${ANDROID_SDK_ROOT:-}" ] && [ -d "$ANDROID_SDK_ROOT" ]; then
    export ANDROID_HOME="$ANDROID_SDK_ROOT"
    return 0
  fi
  local candidates=(
    "$HOME/.cache/rsvp-android/sdk"
    "$HOME/Android/Sdk"
    "$HOME/android-sdk"
    "$HOME/.android-sdk"
    "/opt/android-sdk"
    "$LOCALAPPDATA/Android/Sdk"
    "$HOME/Library/Android/sdk"
  )
  local c
  for c in "${candidates[@]}"; do
    if [ -d "$c" ]; then
      export ANDROID_HOME="$c"
      return 0
    fi
  done
  return 1
}

if [ ! -f local.properties ]; then
  if find_sdk; then
    echo "Используется Android SDK: $ANDROID_HOME"
  else
    echo "Ошибка: не найден Android SDK." >&2
    echo "Задайте ANDROID_HOME или создайте android/local.properties со строкой:" >&2
    echo "  sdk.dir=/путь/к/Android/Sdk" >&2
    exit 1
  fi
fi

./gradlew assembleDebug

APK="app/build/outputs/apk/debug/app-debug.apk"
if [ -f "$APK" ]; then
  echo
  echo "Готово: android/$APK"
  echo "Установка на подключённый телефон: adb install -r android/$APK"
fi
