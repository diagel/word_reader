# Keep default WebView/JS interface behavior.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
