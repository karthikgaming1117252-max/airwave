# Using AIRWAVE on Android

AIRWAVE runs on Android both as an **installable PWA** and as a **native Android APK** built with Capacitor from the exact same shared codebase.

## Option 1: Install Native Android APK

1. Download **`airwave-android.apk`** from the [GitHub Releases](https://github.com/karthikgaming1117252-max/airwave/releases) page (or build locally with `npm run build && npx cap sync android && ./android/gradlew -p android assembleDebug`).
2. Open the `.apk` file on your Android phone and allow installation from your browser/file manager if prompted.
3. Grant **Camera** and **Microphone/Audio** permissions on first launch.

## Option 2: Install PWA from Chrome (No APK Needed)

1. Open **Google Chrome** on your Android phone and navigate to your hosted AIRWAVE HTTPS URL.
2. Tap the **⋮ (three-dot)** menu in the top-right corner.
3. Tap **Install app** (or **Add to Home screen**).
4. Launch from your home screen for full-screen portrait or landscape studio mode.

## Mobile Controls & Tips

- **Front & Rear Camera Switching**: Tap the **Flip Camera** icon in the top bar (or open **Studio → Camera**) to switch between the selfie camera and rear camera.
- **Orientation Support**: Rotate your phone to **Landscape** for a wide multi-octave piano workspace, or use **Portrait** with the compact bottom Studio drawer.
- **Touch Key Editing**: Tap **Edit Keys**, then drag any key with your finger to customize its position on screen.
- **Battery & Performance**: AIRWAVE's Performance Engine automatically optimizes camera resolution and pixel ratio for your phone's CPU/GPU. You can override this anytime under **Studio → Perf**.
