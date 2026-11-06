# MoMo Agent Manager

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

On first use, enter your company name, Ghana contact number, app password
(8–128 characters), and repeat the password. Existing users sign in with their
phone number and app password. Setup and sign-in work offline; all services are
limited to Cash In (Deposit) until verified Premium payment. There is no free
trial access. The top menu opens with its services disabled until payment. Internet
is required only for payment. New members and reinstalled apps must make a new
verified payment; billing sign-in alone never saves or unlocks old paid access.
Verified paid expiry is saved for offline use. Existing records and balances are retained.
Premium days belong only to this installation. Uninstalling or clearing app data
starts Premium at zero, even when signing in with the same phone number. The Premium
button starts MTN `*171#` cash-in using option 3, option 1, the company number
0541021978 twice, and the current price from the server setting. Enter the MoMo PIN
and approve the transfer yourself on the carrier prompt; the app never reads or saves
the PIN. A completed carrier receipt and transaction ID are sent as a claim for manual
company review. Premium remains locked until an admin independently verifies the
transaction in the merchant records and approves it. Approval adds 30 days; early
renewals keep unused local days and each approval counts once. The pre-payment
“will be … continue?” prompt is not a receipt and never activates Premium.
Only the installation that started the claim can receive the approved offline access.
Existing pending Paystack checkouts from older app versions can still be completed.
The app password remains solely the local record sign-in.

The app password is separate from your carrier MoMo PIN. Settings lets you edit
the company name, contact number, and optional company address. Editing the
contact number does not change the sign-in phone number.

On Android, enroll a fingerprint in the phone's security settings, then use
Settings → Sign-in & security → Enable fingerprint sign-in. Android verifies an
enrolled strong biometric and unlocks a per-use Android Keystore key. Password
sign-in remains available if biometrics are cancelled or unavailable. Sign out
from Settings after finishing any pending transaction. A fresh app process
requires sign-in before loading native records or starting USSD.

Android password hashes and biometric credentials are kept in private native
settings, outside record backups; automatic OS app backup is disabled. Agent
and company details are included in manual record exports. Browser/desktop
preview supports local password sign-in, with fingerprint limited to Android.

The small menu beside the app name provides the following supplied MTN services,
using the saved MTN SIM and leaving PIN/final authorization to the agent:

| Service | USSD route |
| --- | --- |
| Pay To Agent | `*171#` → 1 → 1 → number → repeat number → amount → last four phone digits as reference → manual PIN |
| Airtime | `*171*22*amount*number#` → manual PIN |
| Balance | `*171#` → 7 → 1 → manual PIN |
| Cash In Commission | `*171#` → 7 → 2 → 3 → manual PIN |
| Cash Out Commission | `*171#` → 7 → 2 → 1 → manual PIN |
| Small Statement | `*171#` → 7 → 4 → 1 → manual PIN |

Balance, commissions, and statement start when selected. Pay To Agent and Airtime
collect a ten-digit number and amount before starting. Menu replies require the
configured option to be visible; unexpected/protected prompts pause assistance.
The carrier displays query results directly. Balance, commission, and statement
requests never change working capital. Pay To Agent and Airtime use recoverable
transaction drafts and retain matched terminal carrier results. Only confirmed
successful payments reduce MoMo float and increase physical cash by the amount;
unknown carrier results require selecting the actual result. Other networks retain
manual access through a verified shortcode until their sequences are supplied.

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
rebuilding. Android Gradle builds, including signed release APKs and AABs from
Android Studio, rebuild and copy the current web app automatically. Node.js and
the installed npm dependencies are required when building Android. Run
`npm run cap:sync:android` when adding or changing Capacitor plugins or native
configuration before building; the automatic asset refresh does not update native
plugin dependencies. iOS archives and signing are managed in Xcode.

### Android Play signing

The Android release build reads signing credentials from the ignored
`android/key.properties` file. Never commit the keystore or passwords. Create
the file with paths and values for the upload key:

```properties
storeFile=momo-upload-key.jks
storePassword=...
keyAlias=momo-upload
keyPassword=...
```

The original Play upload certificate is not present in this repository. A new
upload key will not match the old certificate; if Play Console reports that the
expected certificate is `F0:F0:41:99:50:DE:9F:53:A7:B4:D5:DE:AC:C3:4A:80:35:8D:C3:71`,
register the new key's certificate in Play Console by requesting an upload-key
reset, then build and upload the new AAB.

Android launcher artwork is preserved in `resources/icon.png`, outside generated
build folders. On Windows, run `./scripts/update-android-icon.ps1` after replacing
it to regenerate the standard, round, and adaptive icons for all screen densities.

## Current mobile limitations

Android records use SQLite; browser, desktop, and iOS records use localStorage.
Uninstalling the Android app or clearing app data removes its database. Use the
existing JSON export/restore controls for backups.
Android USSD assistance uses a native call intent and an accessibility service to
enter configured menu options, the customer number twice, amount, and last-four-digit reference. It stops at
transaction confirmation, a PIN/password field, an unexpected menu, or a two-minute timeout.
USSD remains in Android's carrier dialogs, which may remain visible during entry.
The app never automatically treats menu submission as a successful payment.
After authorization, explicit terminal success/failure labels are recognized and
saved automatically. Success requires the customer number and amount to match
the current transaction. Unclear receipts stay pending for manual review.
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
5. Save each profile separately, then enable MoMo Agent Manager USSD assistance using the
   Accessibility settings button. Android will request Phone permission on first use.
6. Start a cash-in/cash-out. The first use for each network asks you to choose
   your agent SIM, even on a phone with a default calling SIM. The app remembers
   the phone account and passes it to Android for future USSD calls. Change it in
   Settings → Android USSD → Choose / change agent SIM. An unavailable or replaced
   SIM requires a fresh choice. Phone access is requested to list active SIMs;
   on supported Android versions this includes `READ_PHONE_NUMBERS`, required
   for phone-account metadata even though the app never reads the number field.
   the app does not read the SIM phone number. Older devices may show line/carrier
   labels instead of physical slot numbers, and some dialers may still ask for a SIM.

Customer number prefixes suggest the network, with a manual override for the
actual agent SIM. International Ghana numbers are converted to local format for
the USSD reply. For customer 0241234567, the USSD reference is 4567 (leading zeros
are preserved). It is retained with the SQLite transaction. A separate unique EA
record ID prevents repeated transactions for one customer from colliding.
After PIN and carrier confirmation, a recognized result is saved automatically,
without selecting successful/failed. A native receipt containing only outcome and
unique record ID survives app restarts until the SQLite save is acknowledged.
Success receipts are checked against the customer and amount when shown. Short
success receipts can also be recognized after all details were submitted and the
carrier PIN prompt was observed. Unexpected menus pause entry while the app keeps
watching for the final result. Unknown wording or timeout stays pending; after
checking the carrier, select its result directly with one tap. There is no separate
Stop or Review step. Timeouts never imply a payment succeeded or failed.
MTN's supplied `Cash In made for GHS ...` and `Cash Out made for GHS ...`
receipts are recognized using their financial transaction ID and matching payment
amount, after PIN handoff; displayed balances and transaction fees are excluded.
No result is inferred from opening USSD or submitting menu replies. Android requires
enabling accessibility assistance manually once; starting a transaction opens setup
when needed. Afterwards assistance starts with each transaction. Native status
events update the app immediately, with a 400 ms polling fallback and 40 ms
accessibility event coalescing; carrier network response time is outside app control.

Valid customer numbers are remembered automatically when leaving the number field
or starting a transaction. Stored numbers and existing transaction customers appear
as suggestions while typing, with recent numbers shown first. Selecting a suggestion
fills the number, detects its network, and focuses the amount field. Numbers stay in
the local SQLite database, are included in backups, and are cleared by resetting data.

On Android, the SQLite bridge writes settings, transactions, adjustments, closings,
and ledger rows in one SQL transaction. A unique constraint prevents duplicate
references. Existing localStorage records migrate only after a successful SQLite
commit. A save error leaves the pending transaction available for retrying the
save; it does not require repeating USSD. Startup ignores drafts already saved.

App references restart at `EA-YYYYMMDD-000001` each local calendar day. Reserved
numbers persist in SQLite; deleting records does not reuse their references.
History offers status editing and deletion. Successful-to-failed changes and
deletion reverse the original cash/float effect; failed-to-successful changes
apply it once. Corrections commit atomically and remain in the balance ledger.
These actions change local records only, not carrier payments. Previously archived
daily closings remain snapshots of the balances counted at closing time.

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
