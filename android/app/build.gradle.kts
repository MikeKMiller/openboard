plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "io.github.mikekmiller.openboard"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "io.github.mikekmiller.openboard"
        minSdk = 26
        targetSdk = 37
        // CI passes the release tag (v1.2.0 → 1.2.0); local builds are 0.1.0.
        versionName = (project.findProperty("openboardVersion") as String?) ?: "0.1.0"
        versionCode = versionName!!.split('.').map { it.toIntOrNull() ?: 0 }
            .let { (it + listOf(0, 0, 0)).take(3) }.let { it[0] * 10000 + it[1] * 100 + it[2] }.coerceAtLeast(1)
    }

    // Release builds are signed when the release workflow gives a key (ANDROID_KEYSTORE secret); the
    // same key must sign every version, or Android refuses the update.
    val keystore = System.getenv("OPENBOARD_KEYSTORE")?.let(::file)?.takeIf { it.exists() }
    if (keystore != null) {
        signingConfigs.create("release") {
            storeFile = keystore
            storePassword = System.getenv("OPENBOARD_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("OPENBOARD_KEY_ALIAS")
            keyPassword = System.getenv("OPENBOARD_KEY_PASSWORD") ?: System.getenv("OPENBOARD_KEYSTORE_PASSWORD")
        }
    }

    buildTypes {
        release {
            if (keystore != null) {
                signingConfig = signingConfigs.getByName("release")
            } else if (System.getenv("OPENBOARD_SIGN_WITH_DEBUG_KEY") == "1") {
                // The release workflow without signing secrets: installable, but each build has a new
                // key, so a phone can't take the next one as an update without uninstalling first.
                signingConfig = signingConfigs.getByName("debug")
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    testOptions {
        unitTests.isReturnDefaultValues = true
        unitTests.isIncludeAndroidResources = true
        unitTests.all { it.systemProperty("roborazzi.test.record", "true") }
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.12.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.10.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("com.squareup.okhttp3:okhttp-sse:5.5.1")
    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    // Screens rendered on the JVM for the light and dark screenshots (ScreenshotTest).
    testImplementation(composeBom)
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("io.github.takahirom.roborazzi:roborazzi:1.81.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose:1.81.0")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
