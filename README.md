# MoMo Agent Manager

The application lives in `react-momo-agent/`. React and TypeScript power the UI,
Capacitor packages it for Android and iPhone, and Electron packages it for Windows.
The old root Android WebView project has been replaced by Capacitor projects.

## Install and run

Requires Node.js 22 or newer. Run these commands from the repository root:

```sh
npm run install:app
npm run dev
```

## Android

Install Android Studio 2025.2.1 or newer with Android SDK 36 and its bundled JDK.

```sh
npm run android
```

This builds the web app, syncs it into `react-momo-agent/android/`, and opens Android Studio.
Select an emulator or connected phone and click Run. Use Android Studio's signed
APK / App Bundle wizard for a release and configure your own release signing key.

A debug APK is available after building at
`react-momo-agent/android/app/build/outputs/apk/debug/app-debug.apk`.

MTN agent USSD: customer number and amount → *171# → cash-in option 3 or cash-out
option 2 → option 1 (Mobile Money User) → customer number → repeat customer number
→ amount → last four customer-number digits as reference → carrier PIN and
confirmation → automatically record a recognized carrier result. Android requires
enabling USSD assistance once; the app opens setup when needed and automatically
uses assistance on subsequent transactions. Edit the prompt labels if your handset uses different
wording. Android commits confirmed records and balances to native SQLite, with
automatic migration of the earlier localStorage records.

## iPhone / iPad

USSD automation is Android-only. The iOS app supports management and manual recording.

Build and run on a Mac with Xcode 26 or newer and Xcode Command Line Tools.
The `react-momo-agent/ios/` project uses Swift Package Manager.

```sh
npm run install:app
npm run ios
```

In Xcode, choose your signing team and iPhone or simulator, then click Run.
Windows can prepare web assets but cannot compile or run the iOS app.

## Updating mobile apps

After changing the React app, run from the repository root:

```sh
npm run cap:sync:android
# On macOS:
npm run cap:sync:ios
```

`npm run build` also works from the repository root. These commands forward to
the application folder; you can still run its scripts directly from `react-momo-agent/`.

See [the app guide](react-momo-agent/README.md) for desktop commands and limitations.
See [Capacitor environment setup](https://capacitorjs.com/docs/getting-started/environment-setup)
for native build prerequisites.
# Premium subscriptions

Registration, sign-in, transaction records, balances, and settings are stored locally. The app does not connect to a server or require internet access at runtime. Android stores records and Premium access in private SQLite databases; browser and desktop previews use local storage. There is no remote account recovery or cross-device synchronization, so a forgotten app password or cleared app data cannot be recovered online.

On Android, Premium costs **GH₵5.50 for 30 days**. Tap **Pay with MTN** to start the carrier USSD flow; after a matching MobileMoney SMS, Premium activates locally. This requires cellular service and SMS permission, but no internet connection or server approval. Reinstalling the app resets local Premium access.
