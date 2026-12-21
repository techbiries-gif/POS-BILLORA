plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("de.mannodermaus.android-junit5")
}

val hubDomain: String = (project.findProperty("posHubDomain") as String?) ?: "example.invalid"

// One version for PC and Android: the `version` of apps/print-helper/package.json
// (override with -PposHelperVersion=x.y.z only for experiments).
val printHelperDir: File = project.file("../../print-helper")
val helperVersion: String = (project.findProperty("posHelperVersion") as String?)
    ?: (groovy.json.JsonSlurper().parse(File(printHelperDir, "package.json")) as Map<*, *>)["version"] as String

// versionCode = major*10000 + minor*100 + patch (1.2.3 -> 10203). Pre-release suffixes are ignored.
val helperVersionCode: Int = Regex("""^(\d+)\.(\d+)\.(\d+)""").find(helperVersion)
    ?.destructured
    ?.let { (major, minor, patch) -> major.toInt() * 10_000 + minor.toInt() * 100 + patch.toInt() }
    ?: throw GradleException("Cannot derive versionCode from version '$helperVersion' (expected x.y.z)")

// Release signing comes from the environment (CI secrets) or -P properties. The keystore path points at a
// file; CI decodes its base64 secret into one. Without it the release APK is left UNSIGNED.
fun signingSetting(name: String): String? =
    (System.getenv(name) ?: project.findProperty(name) as String?)?.takeIf { it.isNotBlank() }

val releaseKeystore: String? = signingSetting("POS_ANDROID_KEYSTORE")
val releaseSigningReady: Boolean = releaseKeystore != null &&
    signingSetting("POS_ANDROID_KEYSTORE_PASSWORD") != null &&
    signingSetting("POS_ANDROID_KEY_ALIAS") != null &&
    signingSetting("POS_ANDROID_KEY_PASSWORD") != null

android {
    namespace = "com.posbase.printhelper"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.posbase.printhelper"
        minSdk = 26
        targetSdk = 34
        versionCode = helperVersionCode
        versionName = helperVersion
        buildConfigField("String", "HUB_DOMAIN", "\"$hubDomain\"")
        buildConfigField("String", "HELPER_VERSION", "\"$helperVersion\"")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (releaseSigningReady) {
            create("release") {
                storeFile = file(requireNotNull(releaseKeystore))
                storePassword = signingSetting("POS_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = signingSetting("POS_ANDROID_KEY_ALIAS")
                keyPassword = signingSetting("POS_ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (releaseSigningReady) signingConfigs.getByName("release") else null
        }
    }
}

kotlin {
    jvmToolchain(17)
}

// One shared case table: the TypeScript contract keeps origins.json and private-hosts.json in
// apps/print-helper/contract/cases. Copy them (unchanged) onto the unit-test classpath root.
val copySharedCases by tasks.registering(Copy::class) {
    from(project.file("../../print-helper/contract/cases"))
    into(layout.buildDirectory.dir("generated/sharedCases"))
}

android.sourceSets.getByName("test").resources.srcDir(layout.buildDirectory.dir("generated/sharedCases"))

tasks.named("preBuild") { dependsOn(copySharedCases) }
tasks.matching { it.name.startsWith("process") && it.name.endsWith("UnitTestJavaRes") }
    .configureEach { dependsOn(copySharedCases) }

// Copies the release APK to apps/print-helper/dist/pos-print-helper.apk (next to the PC binaries). Copy, not
// Sync: dist/ also holds the PC binaries and manifest.json. `-PposRequireSigned=true` (tag builds in CI)
// refuses an unsigned APK. Then run ci/add-apk-to-manifest.mjs to record its sha256.
val releaseApk by tasks.registering(Copy::class) {
    dependsOn("assembleRelease")
    from(layout.buildDirectory.dir("outputs/apk/release")) {
        include(if (releaseSigningReady) "app-release.apk" else "app-release-unsigned.apk")
        rename { "pos-print-helper.apk" }
    }
    into(File(printHelperDir, "dist"))
    doFirst {
        if (!releaseSigningReady) {
            if (project.findProperty("posRequireSigned") == "true") {
                throw GradleException(
                    "Release signing is not configured (POS_ANDROID_KEYSTORE, POS_ANDROID_KEYSTORE_PASSWORD, " +
                        "POS_ANDROID_KEY_ALIAS, POS_ANDROID_KEY_PASSWORD) and -PposRequireSigned=true was given.",
                )
            }
            logger.warn("WARNING: release signing is not configured; pos-print-helper.apk is UNSIGNED and cannot be installed.")
        }
    }
}

dependencies {
    implementation("org.nanohttpd:nanohttpd:2.3.1")

    // Android's org.json is a stub in local JVM unit tests; give the tests a real one.
    testImplementation("org.json:json:20240303")
    testImplementation("org.junit.jupiter:junit-jupiter:5.10.3")

    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    androidTestImplementation("junit:junit:4.13.2")
}
