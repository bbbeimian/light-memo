# Keep JavascriptInterface bridge methods intact if minify is ever enabled
-keepclassmembers class com.feishumemo.app.MainActivity$NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
