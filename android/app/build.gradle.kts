plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Version comes from the root package.json so desktop and Android releases
// always share one number.
val appVersion: String = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"")
    .find(rootDir.resolve("../package.json").readText())!!.groupValues[1]
val (major, minor, patch) = appVersion.split(".").map { it.toInt() }

android {
    namespace = "com.signal.foldershare"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.signal.foldershare"
        // Android 11+: "All files access" gives real filesystem paths, which the
        // share server streams from directly.
        minSdk = 30
        targetSdk = 35
        versionCode = major * 10000 + minor * 100 + patch
        versionName = appVersion
        ndk { abiFilters += "arm64-v8a" }
    }

    // CI signs with a keystore from repository secrets; local release builds
    // without one fall back to the debug key so they still install.
    val keystore = System.getenv("SIGNAL_KEYSTORE")
    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("SIGNAL_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("SIGNAL_KEY_ALIAS")
            keyPassword = System.getenv("SIGNAL_KEY_PASSWORD")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    // cloudflared ships as libcloudflared.so so Android installs it into the
    // app's native library dir - the only place an app may exec a binary from.
    // Legacy packaging makes the installer extract it there as a real file.
    packaging { jniLibs { useLegacyPackaging = true } }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    testImplementation("junit:junit:4.13.2")
    // android.jar only has stubs for org.json; the real one runs the JVM tests.
    testImplementation("org.json:json:20240303")
}

// Dashboard (frontend/dist) + recipient page assets, generated from the same
// sources the desktop server uses.
val webAssets by tasks.registering(Exec::class) {
    workingDir = rootDir.resolve("..")
    commandLine("node", "scripts/android-assets.mjs")
}
tasks.named("preBuild") { dependsOn(webAssets) }
