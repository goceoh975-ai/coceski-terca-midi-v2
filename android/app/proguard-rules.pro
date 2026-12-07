# Keep JavascriptInterface methods for USB OTG MIDI bridge
-keepclassmembers class com.coceski.tercamidi.MainActivity$AndroidMidiBridge {
    @android.webkit.JavascriptInterface <methods>;
}
