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

Premium supports a 30-day trial, offline expiry locking, and offline MTN renewal. Tap **Pay with MTN** to start a payment to **0541021978**; after the official MobileMoney SMS confirms the configured amount and recipient **EMMANUEL ACKAH**, Premium activates locally for 30 days. No transaction ID entry or internet connection is needed for this confirmation. The last server-configured price is cached on the device; a fresh installation defaults to **GH₵5.50**. Android stores access in a separate private SQLite database. SMS permission is required for automatic confirmation. Trial history, account reporting, referrals, and account recovery still use the billing server when online. See [Premium server setup](premium-server/README.md) for server configuration and recovery.
