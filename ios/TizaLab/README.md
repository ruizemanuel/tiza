# TizaLab (iOS)

A lab app that measures the startup risks of Tiza on iOS (R3, R5 and R11 in `docs/validaciones-arranque.md`). It is not the product: it has one screen with one button per experiment, a list of results and a JSON export.

| Id | What it does |
|---|---|
| E1 | Hybrid session through Firebase AI Logic: the system model first, `gemini-3.8-flash` as fallback. `detail` records which model answered. |
| E2 | Session with only the system model, no fallback. |
| E3 | Ten runs of a two-sentence note for a family, each in a new local-only session, with the time and text of each run. |
| E4 | E1 and E2 again, meant to be run in airplane mode. `detail` records the network state. |
| E5a, E5b | One text call and one image call to `gemini-3.8-flash`, with App Check enforced. |
| E6 | Finds the two QR codes of a printed slip with Vision, matches the slip with `TizaCore`, and crops each answer box and the boxes view at 10 px per mm. |
| E7 | Vision OCR (accurate, Spanish and English) on one crop. |

Every model call goes through Firebase AI Logic. The app never imports Apple's FoundationModels framework. Vision (E6, E7) is not a language model.

## Requirements

- Xcode 26.2 or later.
- An iPhone with iOS 26 or later and Apple Intelligence turned on (E1 to E4 need the system model).
- A Firebase project with AI Logic (Gemini Developer API) and App Check enabled.

## Firebase SDK version

The package is pinned to Firebase iOS SDK 12.x (`upToNextMajorVersion` from 12.13.0; `Package.resolved` has 12.19.3). Do not move it to 13.x: 13.0.0 removed `HybridModel`, `SystemLanguageModel` and `GenerativeModelSession`, which are the only way to reach the system model through Firebase. See "SDK differences" in `docs/validaciones-arranque.md`.

## Build with your own Firebase project

1. In the Firebase console, register an iOS app. Use the bundle identifier `app.tiza.lab`, or your own and pass it as `PRODUCT_BUNDLE_IDENTIFIER=...` in the commands below.
2. Download its `GoogleService-Info.plist` and put it in `ios/TizaLab/TizaLab/`. The file is ignored by git and Xcode picks it up from that folder. Without it the app still opens, and the model experiments report that Firebase is not configured.
3. Build. To check that it compiles, without signing:

   ```bash
   xcodebuild -project ios/TizaLab/TizaLab.xcodeproj -scheme TizaLab \
     -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
   ```

   The project has no shared scheme: `xcodebuild` creates the `TizaLab` scheme from the target. This command was checked on a clean clone, without `GoogleService-Info.plist`.

   To install on a device, the build has to be signed. The signing team is not stored in the project (`CODE_SIGN_STYLE = Automatic`, no team). Pick your team in Xcode without committing that change, or pass it on the command line. This command was not tested here:

   ```bash
   xcodebuild -project ios/TizaLab/TizaLab.xcodeproj -scheme TizaLab \
     -destination 'generic/platform=iOS' DEVELOPMENT_TEAM=<your team id> -allowProvisioningUpdates build
   ```

   The measurements in `docs/validaciones-arranque.md` used the unsigned build above with `-configuration Release`, signed afterwards with `codesign` and a development profile, and installed with `xcrun devicectl device install app`. The app uses no capability that needs an explicit App ID.

## Register the App Check debug token

The app uses the App Check debug provider. With App Check enforced, cloud calls (E5, and E1 when it falls back) fail until the token of this install is registered.

1. Launch the app. The token is at the top of the screen, with a button to copy it. It is also printed to the console as `TizaLab App Check debug token: <token>`.
2. In the Firebase console, open App Check, then Apps, choose the iOS app, and open "Manage debug tokens". Add the token.
3. In the app, tap "Probar el canje del debug token". It reports `ok` once the token is accepted. It does not call a model.

The token is a secret: do not commit it. Deleting the app creates a new one.

## Running the experiments

Tap a button and wait for its result to appear in the list. "Exportar JSON" writes `ios-models-<date>.json` to the app's Documents folder and offers to share it. The app's Documents folder is visible in Files and in Finder.

Results accumulate until you tap "Borrar los resultados". Each one ends its `detail` with `at=<time>`, when it was saved, in ISO 8601 UTC. The device, OS and SDK at the top of the JSON are those at export time, so clear the results after installing a new build.

- E4: turn airplane mode on, tap E4, then turn it off.
- E5b: sends the first crop of the last E6 run on screen, or a sample image with the number 48 if there is none. `detail` records which one as `input=`, with its size.
- E6: choose a photo of a slip from the photo library. The result shows the fit residual in pixels and millimetres and the scale in px per mm. The crops are also saved to `Documents/e6/<run>/`.
- E7: tap one of the crops from E6, or choose a photo to read as a crop. A chosen photo is read with its EXIF orientation.

### From the command line

For repeatable measurements the app accepts launch arguments:

```bash
# Run experiments at launch, in order. Names: E1 E2 E3 E4 E5a E5b appcheck
# E5b from the command line always sends the sample image with the number 48
# Also: export (only writes the JSON), reset (drops all results) and reset-slip (drops the E6 and E7 results)
xcrun devicectl device process launch --device <device> app.tiza.lab -- -tizalab-run E1,E2,E3

# Run E6 and E7 on photos copied to Documents/inbox/ of the app
xcrun devicectl device copy to --device <device> --domain-type appDataContainer \
  --domain-identifier app.tiza.lab --source up.jpg --destination Documents/inbox/up.jpg
xcrun devicectl device process launch --device <device> app.tiza.lab -- -tizalab-e6 up.jpg -tizalab-boxes 5
```

When the run ends the app exports the JSON and writes `Documents/automation-done.txt`.
