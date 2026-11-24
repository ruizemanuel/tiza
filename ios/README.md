# Tiza for iPhone

The teacher's iPhone app for Tiza. It works on the same Firebase account and data as the web app: it photographs the paper slips of an approved ticket, has their answer boxes read in the cloud, and shows the review, the results and the notes for families. A value is accepted only when two independent readings, by two different cloud models, agree after normalization. Even then, an improper fraction without a whole part, such as 81/2, goes to the teacher: both models read a mixed number like "8 1/2" that way.

This folder holds three things:

- `Tiza/`: the app (`Tiza.xcodeproj`, scheme `Tiza`, bundle identifier `app.tiza`). This README is about it.
- `TizaCore/`: the Swift package with all the logic that needs no Firebase, tested with `swift test` against the same JSON vectors as the web.
- `TizaLab/`: the lab app of the startup checks. It is not the product; see [`TizaLab/README.md`](TizaLab/README.md).

Every step below says whether it was run during plan 3, the iOS plan. A step marked **Not run** is written from the code and the documentation only.

## What the app does

- Sign-in with Google, on the same account as the web app.
- Home lists the classes and their tickets. Each class can be linked to this iPhone by scanning the link code that the web app shows, or by typing the class's recovery code. Only then does the iPhone show the students' names: the roster is stored encrypted, and the class key stays in this iPhone's keychain, never in Firebase.
- Capture: the camera takes the photo by itself when a slip's two QR codes are steady, and there is always a shutter button. The photo never leaves the phone. The app crops the answer boxes and uploads only those crops and the two views made from them.
- Reading: the iPhone reads only in the cloud, through Firebase AI Logic. Reading 1 uses `gemini-3.1-flash-lite` on the boxes view and reading 2 uses `gemini-3.5-flash-lite` on the reversed view. The model names come from Remote Config.
- One-tap review of the boxes that need the teacher, then the results with their evidence and the groups for the next day.
- Notes for each student, written on the iPhone by Apple's on-device model through Firebase AI Logic. The message for the families tries the on-device model first and falls back to the cloud. Every AI output is labelled "On a device" or "In the cloud", by where it really ran.
- The interface follows the iPhone's language: Spanish if the iPhone is in Spanish, English otherwise.

## What it does not do

- It does not create classes or tickets, and it does not print. A ticket is made and approved in the web app; the iPhone shows a draft dimmed.
- It does not classify unexpected answers and does not write the reteach plan. It shows the suggestions that the computer made, and the teacher can confirm or reject each one. It also shows the plan if one exists.
- It does not read slips on the device: every reading goes to the cloud.

Those jobs belong to the computer.

## Requirements

- A Mac with Xcode 26.2. Plan 3 used Xcode 26.2 (17C52), with Swift 6.2.3, on macOS 26.2. Other Xcode versions were not tried.
- iOS 26 or later. The deployment target is iOS 26.0. The app is for iPhone only, in portrait.
- For the simulator: an iOS 26.2 simulator. Plan 3 used an iPhone 17 simulator. If Xcode lists no iOS 26.2 simulator, download its runtime in Xcode, under Settings, Components.
- For the notes written on the device: an iPhone with Apple Intelligence turned on. Plan 3 measured them only on an iPhone 16 with iOS 26.6.1 (see [the measurements](../docs/startup-validations.md#on-device-notes-and-the-class-message-on-the-iphone-plan-3-task-15-step-5)). Apple's list of Apple Intelligence devices includes the iPhone 15 Pro, the iPhone 15 Pro Max and the iPhone 16 models and later ([Apple Support, article 121115](https://support.apple.com/en-us/121115), read on 2026-11-23; that page now describes iOS 27). Without that model, the app writes one note per group from a template, as the code says; that path was not exercised in plan 3.
- A full clone of the repository, not only `ios/`. The app bundles the sample class from `shared/vectors/demo.json` and its 12 photos from `web/public/demo/photos/`. The iOS build has no Node or npm step: the target has only the Sources, Frameworks and Resources build phases.
- Node.js with npm, only for two steps outside the build: `npx firebase-tools` in section 1, and `npm ci` then `npm test` at the root, which run the repository's other tests and the leak check. Plan 3 used Node.js 22.23.2 with npm 10.9.8.
- A Firebase project of your own, set up as below.

## Why the Firebase SDK stays at 12.19.3

The project pins `firebase-ios-sdk` to exactly 12.19.3. `GoogleSignIn-iOS` is set to "up to next major" from 10.1.0, and `Package.resolved` is committed (it has 10.1.0).

Do not move Firebase to 13.x. Firebase iOS SDK 13.0.0 removed `GenerativeModelSession`, `SystemLanguageModel` and `HybridModel`, and these are the only way to reach Apple's on-device model through Firebase AI Logic. The notes and the families' message are built on them. The details are in "Firebase AI Logic iOS (task 10)" in [`docs/startup-validations.md`](../docs/startup-validations.md#firebase-ai-logic-ios-task-10).

## 1. Set up a Firebase project

**Not run in plan 3.** Plan 3 used the project `tiza-e1a49`, which was set up before plan 3, and these steps were not repeated on a new project. They follow the repository's files and Firebase's documentation. Tiza needs no billing: no Cloud Functions, no Cloud Storage.

1. Create a Firebase project in the [Firebase console](https://console.firebase.google.com/).
2. **Authentication.** Under Security, Authentication, open Sign-in method and enable the **Google** provider.
3. **The iOS app.** In Project settings, add an iOS app with the bundle identifier `app.tiza`. If you will sign the app for your own iPhone, read "Sign for your iPhone" below first: you may need a bundle identifier of your own, and then you register that one here. Download its `GoogleService-Info.plist`. Download it after step 2, so that it has `CLIENT_ID` and `REVERSED_CLIENT_ID`; Firebase's documentation asks for a new copy of the file once Google sign-in is enabled.
4. **Firebase AI Logic.** Open AI Logic, choose Get started, and pick the **Gemini Developer API**.
5. **Firestore.** Create a Firestore database. Then deploy the repository's rules (`firestore.rules`: each user reads and writes only under `users/{uid}`) and its field overrides (`firestore.indexes.json`). From the root of the clone:

   ```bash
   npx firebase-tools login
   npx firebase-tools deploy --only firestore,remoteconfig --project <your-project-id>
   ```

   The same command also publishes the Remote Config template, `remoteconfig.template.json` (step 6).
6. **Remote Config.** The template holds the model lists, the switch for cloud images and the image retention. The app has the same values built in as its defaults (`ios/Tiza/Tiza/Firebase/ConfigService.swift`), so it also runs before the template is published.
7. **App Check.** The app uses only the debug provider (see "Limits"), so App Check needs the debug token of each install, which you add in section 4. If you enforce App Check for AI Logic, as `tiza-e1a49` does, a cloud call from an install works only once that install's token is registered.

## 2. Add the Firebase file and `Local.xcconfig`

Both files stay on your Mac. Git ignores both, and `npm test` fails if either one gets into the git index (`scripts/leakCheck.test.mjs`).

1. Put the `GoogleService-Info.plist` from step 3 at `ios/Tiza/Tiza/GoogleService-Info.plist`. Xcode bundles any file in that folder, so the project needs no change.
2. Create `ios/Tiza/Config/Local.xcconfig` from the example:

   ```bash
   cp ios/Tiza/Config/Local.xcconfig.example ios/Tiza/Config/Local.xcconfig
   /usr/libexec/PlistBuddy -c 'Print :REVERSED_CLIENT_ID' ios/Tiza/Tiza/GoogleService-Info.plist
   ```

   Open `Local.xcconfig` and set:

   - `TIZA_REVERSED_CLIENT_ID` to the value that the second command prints. It is the URL scheme that brings Google sign-in back to the app.
   - `DEVELOPMENT_TEAM` to your Apple team id, for a signed build. The unsigned build and the simulator do not use it.

   `Base.xcconfig` includes `Local.xcconfig` if it exists. The team never goes into the project file.

**Checked** in plan 3's check from a clean clone (R8), on 2026-11-23:

- The plist was copied to `ios/Tiza/Tiza/`, `Local.xcconfig` was made with `cp`, and the value that `PlistBuddy` printed went into `TIZA_REVERSED_CLIENT_ID`.
- `DEVELOPMENT_TEAM` stayed at the example's placeholder. `git status --porcelain` printed nothing: git ignores both files, and `ios/DerivedData` too.
- The simulator build of section 3, run with `clean build`, succeeded. Xcode still signed it with "Sign to Run Locally", with the placeholder team.

Without `GoogleService-Info.plist`, or without `TIZA_REVERSED_CLIENT_ID`, the app still builds. It then opens on a "Tiza is not set up" screen that says what is missing, instead of signing in. In R8, a build of the clean clone with neither file opened on that screen, with the text for the missing `GoogleService-Info.plist`. The screen for a missing `TIZA_REVERSED_CLIENT_ID` comes from the code (`ios/Tiza/Tiza/TizaApp.swift`) and was not looked at.

After you add, replace or remove `GoogleService-Info.plist`, run the build with `clean build` instead of `build`. An incremental build keeps the old copy inside the app; plan 3 saw that happen.

## 3. Build

Run every command from the root of the clone. The first build downloads the Swift packages.

### Check that it compiles, unsigned

```bash
xcodebuild -project ios/Tiza/Tiza.xcodeproj -scheme Tiza \
  -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
```

**Checked.** It ends with `** BUILD SUCCEEDED **`. Plan 3 ran it after every app task, and it was run again for this README on 2026-11-23. This build cannot be installed.

### Run on the simulator

```bash
xcodebuild -project ios/Tiza/Tiza.xcodeproj -scheme Tiza \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=26.2' \
  -derivedDataPath ios/DerivedData build
xcrun simctl boot 'iPhone 17'
open -a Simulator
xcrun simctl install 'iPhone 17' ios/DerivedData/Build/Products/Debug-iphonesimulator/Tiza.app
xcrun simctl launch --console-pty 'iPhone 17' app.tiza
```

**Checked:** these five commands ran exactly as written in R8, plan 3's check from a clean clone, on 2026-11-23. They ran on a new simulator named "iPhone 17", with iOS 26.2, on a Mac with no Apple account in Xcode.

- The build ended with `** BUILD SUCCEEDED **`, and Xcode signed it for the simulator with "Sign to Run Locally".
- Without the Firebase file, the app opened on the "Tiza is not set up" screen.
- With the files of section 2, the app printed its debug token and opened on the sign-in screen.

Skip `simctl boot` if that simulator is already running. The commands name the simulator, so that they reach the one you booted even when another one is running. If you have more than one simulator called "iPhone 17", use the id that `xcrun simctl list devices` gives instead of the name. Git ignores `ios/DerivedData`.

The simulator has no camera. In R8 the capture page said so ("This device has no camera Tiza can use.") and offered "Use sample photos" instead.

### Sign for your iPhone

```bash
xcodebuild -project ios/Tiza/Tiza.xcodeproj -scheme Tiza \
  -destination 'generic/platform=iOS' -derivedDataPath ios/DerivedData \
  -allowProvisioningUpdates build
xcrun devicectl list devices
xcrun devicectl device install app --device <device id> \
  ios/DerivedData/Build/Products/Debug-iphoneos/Tiza.app
```

**Not run.** The Mac of plan 3 has no Apple account in Xcode, and its iPhone builds were signed by hand outside this README. The signing team comes from `DEVELOPMENT_TEAM` in `Local.xcconfig`. The project uses automatic signing, so Xcode must be signed in to an Apple account of that team (Xcode, Settings, Accounts). The `devicectl` install command is the one that plan 3 used for its own signed builds.

Xcode's automatic signing registers the bundle identifier for your team, and Apple refuses an identifier that another team already holds. If `app.tiza` is refused, register your own identifier for the iOS app in Firebase (step 3) and add `PRODUCT_BUNDLE_IDENTIFIER=<your identifier>` to the `xcodebuild` command. Launch the app with `xcrun devicectl device process launch --console --device <device id> <bundle identifier>` to see its console. The iPhone also needs Developer Mode on, as for any development build.

## 4. Register the App Check debug token

Each install has its own debug token: the iPhone, and each simulator. The app prints it at launch:

```
Tiza App Check debug token: <token>
```

It appears in Xcode's console, or in the output of `simctl launch --console-pty` above. The console also shows the same token in a line of the App Check SDK (`[AppCheckCore] … App Check debug token: '<token>'`). After sign-in, Settings shows it too, under "App Check debug token", with a "Copy the token" button.

1. In the Firebase console, open Security, App Check, and the **Apps** tab.
2. Find the iOS app, open its overflow menu (⋮), and choose **Manage debug tokens**.
3. Add the token. The console asks for a name as well as the value. Any name will do: it only labels the token in the console, for example "iPhone 17 simulator".

**Checked:** in plan 3, the token of the iPhone 16 and that of the first simulator were registered this way, and the iPhone's cloud readings were answered afterwards ([R5](../docs/startup-validations.md#r5-app-check-enforced)). In R8, the token of the new simulator was registered by following these steps, and the Settings row with its copy button showed on that simulator. The token is a secret: do not commit it or share it. Installing a new build over the app keeps its token, and plan 3 always did that. Deleting the app, or using a new simulator, gives a new token, which must be registered again.

## 5. Sign in and load the sample class

The sample class needs no printed slips and no camera.

1. Sign in with Google. **Checked** on the iPhone 17 simulator and on the iPhone 16 in plan 3.
2. On Home, tap **Load sample class**. It adds a class of 14 students with fictional names and the approved ticket `DEM00001`, on fractions, and gives this iPhone its key. The button shows while the account has no sample class, or this iPhone has no key for it.
3. In Settings, under "Where slips are read", choose **Cloud**. With the default, **Automatic**, the slips wait for the computer if a computer that reads slips was active on this account in the last 24 hours, and go to the cloud if not.
4. Open the ticket, open the capture page and tap **Use sample photos**. The 12 photos of its slips go through the same steps as a camera photo. Keep the app open: it reads in the cloud while it is in the foreground. The boxes then show on the ticket's read page, and those that need the teacher on its review page.

**Checked** in R8 on the new simulator, with the labels in Spanish, on 2026-11-23. The texts quoted below are the English strings of the app's catalog for what R8 saw in Spanish:

- Step 1: Google sign-in, with an account that had no Tiza data, came back to the app.
- Step 2: Home said "No classes yet. Create one on the computer." and offered **Load sample class**. Tapping it added the class "Grade 5 · Room 12", with 14 students and its Students row showing "Linked", and its ticket "Adding and comparing fractions".
- Step 3: Settings showed the three options, Only my devices, Automatic (marked "Default") and Cloud, and Cloud was chosen.
- Step 4, the capture: at first the simulator rejected all 12 sample photos with Vision error 9. After the fix in `ios/TizaCore/Sources/TizaCore/Capture/QrDetect.swift` (see "Limits"), "Use sample photos" gave "Submitted 12 of 14" in about 17 s, and rejected nothing.
- Step 4, the reading: it started in the cloud and accepted boxes, but it did not finish during R8. 17 minutes after the capture, 20 of the 60 boxes were accepted and 40 were still waiting for a reading. Reading 1's model, `gemini-3.1-flash-lite`, had answered 29 of its 34 calls with a server error (HTTP 500), while reading 2's model answered 13 of its 14. So R8 has no final result for the sample on the simulator ([R8](../docs/startup-validations.md#r8-ios-build-instructions-from-a-clean-clone)).

**Checked** on the iPhone 16 in plan 3, with the labels in Spanish: the class and the ticket appeared, and 12 of 12 photos were saved, with the 5 boxes of seat 10 sent to review. In a later cloud reading of the 12 sample photos on the same iPhone, 52 of the 60 boxes were accepted, 2 were blank and 6 went to review, with no silent error. All the numbers are in [R5](../docs/startup-validations.md#r5-app-check-enforced).

**When a cloud model fails,** the box waits for a reading. It is never accepted on one reading alone, and the app tries again on its own. This is what R8 saw while reading 1's model answered with server errors:

- The read page said "Next readings: in the cloud" and offered "Read now in the cloud".
- In the results, "How this ticket was read" counted the boxes as "Waiting for a reading", and the calls as "Failed calls".

## Tests

```bash
(cd ios/TizaCore && swift test)
(cd ios/TizaCore && xcodebuild test -scheme TizaCore \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=26.2')
npm ci
npm test
```

**Checked** on 2026-11-24, at `b69d069`:

- On macOS, `swift test` passed 405 tests in 49 suites.
- On the iOS 26.2 simulator, `xcodebuild test` passed 404 tests and ended with `** TEST SUCCEEDED **`. The one test fewer is an exit test that runs only on macOS.
- Two parity tests are skipped unless `TIZA_PARITY=1` is set. They compare the iOS rectification and QR detection with the web's batch of 184 photos ([R2](../docs/startup-validations.md#r2-printed-slip-detection)).
- `npm test` runs the TypeScript tests of `shared/` and `web/`, and the scripts' tests, the leak check included. It needs `npm ci` first.

## Limits

- **App Check uses only the debug provider, in every build.** There is no App Attest, which needs an explicit App ID, and no DeviceCheck. With App Check enforced, an install reaches AI Logic only once its token is registered by hand. Firebase's documentation says not to use the debug provider in an app used by real users.
- **No TestFlight or App Store build** was made. The app runs only from a build on your own Mac.
- **Times are from Debug builds.** Release builds were not measured.
- **One Firebase project only.** Plan 3 used only `tiza-e1a49`. Setting up a new project (section 1) was not tried.
- **On the simulator, QR codes are read with an older revision of Vision's detector, on the CPU.** The current revision does not run there (`ios/TizaCore/Sources/TizaCore/Capture/QrDetect.swift`). The iPhone and macOS use the current one, so a sample photo can come out a little differently on the simulator than on an iPhone.
- **On the simulator** the link-code scanner cannot start. The class screen then offers only the recovery code, as the code says; that screen was not looked at on the simulator.

What was measured on the iPhone and the simulator, with its numbers, is in [`docs/startup-validations.md`](../docs/startup-validations.md): R2, R5, R7 and R8, and the sections for plan 3 at the end.
