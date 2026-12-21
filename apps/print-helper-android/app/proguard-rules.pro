# NanoHTTPD is used directly (HelperServer extends NanoHTTPD) but it also creates its own helper
# objects (default temp-file manager, thread pool, response classes) through paths R8 can strip or
# rename; keep the library whole. It is small.
-keep class fi.iki.elonen.** { *; }
-dontwarn fi.iki.elonen.**

# Optional javax classes some NanoHTTPD code paths mention but Android does not ship.
-dontwarn javax.net.ssl.**
-dontwarn javax.naming.**

# org.json is the platform's own implementation on Android; nothing to keep or bundle.
# Components named in AndroidManifest.xml (service, receiver, activity) are kept by AGP automatically.

# Keep line numbers in crash reports from the field.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
