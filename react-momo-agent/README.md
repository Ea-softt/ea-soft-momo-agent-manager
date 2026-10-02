# EA-Soft MoMo Agent Manager

React + TypeScript application with Capacitor Android/iOS projects and an Electron
Windows wrapper. Android stores records in its private native SQLite database,
`easoft_momo_agent.db`. Browser, desktop, and iOS retain localStorage persistence.

## Setup

Use Node.js 22 or newer and run `npm ci` in this folder.

| Target | Command | Requirements |
| --- | --- | --- |
| Web | `npm run dev` | Browser; http://localhost:3000 |
| Android | `npm run android` | Android Studio 2025.2.1+, SDK 36, bundled JDK |
| iPhone / iPad | `npm run ios` | macOS, Xcode 26+, Command Line Tools |
| Windows | `npm run build` then `npm run electron:start` | Windows |
| Windows installer | `npm run electron:build:win` | Output in `release/` |

The Android and iOS projects are already generated; do not run `cap add` again.
Mobile commands build the web UI, sync native projects, and open the IDE.
For Android, select a connected phone or emulator and click Run. For iOS, select
an Apple signing team and iPhone or simulator in Xcode and click Run.

## Layout

```text
android/                 Capacitor Android native project
ios/                     Capacitor iOS native project (Swift Package Manager)
capacitor.config.ts      App ID com.easoft.momoagent; web assets from dist/
electron/main.cjs        Windows desktop entry
src/App.tsx              Application UI
src/database/database.ts Local data manager
src/services/            Telco dialer helper
```

Capacitor's Android launcher is Kotlin (in src/main/kotlin); business logic and UI stay in
TypeScript. The legacy root `app/src/*/java` folders and Gradle project are removed.

## Syncing changes

```sh
npm run cap:sync:android
# macOS:
npm run cap:sync:ios
```

Use `npm run cap:open:android` or `npm run cap:open:ios` to reopen a project without
rebuilding. Signed release APK/AAB files are produced in Android Studio. iOS
archives and signing are managed in Xcode.

## Current mobile limitations

Android records use SQLite; browser, desktop, and iOS records use localStorage.
Uninstalling the Android app or clearing app data removes its database. Use the
existing JSON export/restore controls for backups.
Android USSD assistance uses a native call intent and an accessibility service to
enter configured menu options, the customer number twice, amount, and last-four-digit reference. It stops at
transaction confirmation, a PIN/password field, an unexpected menu, or a two-minute timeout.
USSD remains in Android's carrier dialogs, which may remain visible during entry.
The app never automatically treats menu submission as a successful payment.
After completing authorization, verify the carrier result and record it in the app.
There is no Hubtel or provider API integration and no automatic SMS receipt verification.

## Android USSD setup

1. Install the updated APK on a real Android phone with an agent SIM.
2. In Settings → Android USSD, select the agent SIM network and cash-in/cash-out.
3. MTN is prefilled with the supplied sequence: *171#, cash-in 3 or cash-out 2,
   option 1 (Mobile Money User), customer number, repeated customer number, amount,
   and the customer's last four number digits as reference. Prompt labels use the supplied wording;
   edit them if the live handset menu differs.
   Number, repeated-number, amount and reference fields recognize common carrier
   wording (for example, "Enter customer number" and "Enter mobile number") and
   use the values already entered in the app. Menu options still follow the saved labels.
   Telecel and AT profiles are blank until their agent menus are supplied.
4. Use one `expected prompt text => reply` per line. Replies may be one/two-digit
   menu options, `{{phone}}`, `{{phoneConfirm}}`, `{{amount}}`, or `{{reference}}`.
   MTN requires the six steps above, with reference as the final automatic step.
   The repeated-number prompt must clearly identify number confirmation. Stop the
   profile before final transaction confirmation and PIN entry; never store a PIN.
5. Save each profile separately, then enable EA-Soft USSD assistance using the
   Accessibility settings button. Android will request Phone permission on first use.
6. Start a cash-in/cash-out from the app. If Android asks for a SIM, select the
   matching agent SIM. Choose a default calling SIM in Android settings to avoid
   the chooser on subsequent runs where supported.

Customer number prefixes suggest the network, with a manual override for the
actual agent SIM. International Ghana numbers are converted to local format for
the USSD reply. For customer 0241234567, the USSD reference is 4567 (leading zeros
are preserved). It is retained with the SQLite transaction. A separate unique EA
record ID prevents repeated transactions for one customer from colliding.
After PIN and carrier confirmation, tap **Verified successful — Save**. No result
is inferred from opening USSD or submitting menu replies.

On Android, the SQLite bridge writes settings, transactions, adjustments, closings,
and ledger rows in one SQL transaction. A unique constraint prevents duplicate
references. Existing localStorage records migrate only after a successful SQLite
commit. A save error leaves the pending transaction available for retrying the
save; it does not require repeating USSD. Startup ignores drafts already saved.

The exact menu labels must match the actual handset; the runner accepts a
case-insensitive substring match. A mismatch stops automatic entry and leaves
the session for manual completion/cancellation. Stopping assistance does not cancel
the carrier session. Do not retry until its result is known.

An emulator without a working SIM cannot validate real USSD. Real network flows
still require handset testing. iPhone, browser, and desktop support manual recording;
they do not run this Android automation.

Run `npm test` from the repository root for profile, reference, persistence,
migration, and SQLite constraint checks.
Android prompt-protection tests run with `:app:testDebugUnitTest` via Gradle.

Native builds and device testing require the platform tools above. See
[Capacitor setup](https://capacitorjs.com/docs/getting-started/environment-setup).

