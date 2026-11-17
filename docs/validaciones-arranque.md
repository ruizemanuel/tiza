# Startup validations

These are the startup risks of plan 1. Each one decides whether the design stays as it is. Tasks 8, 10 and 11 fill in each section with what they measured, and nothing else. Task 12 adds a summary table at the top and the decision.

## R1: Gemini Nano through the Firebase SDK

Risk: Nano through Firebase AI Logic (image input and structured output) reads as well as it did through the direct Prompt API in the spike, also with the boxes view. If it does not: adjust instructions and schemas, then measure again.

- **What was measured:** run 1 on 2026-11-16, the `local` recipe without the arbiter, in `/lab/set-a` on Emanuel's Chrome on the PC. Both sheets of set A: 42 boxes in scope, in 10 virtual slips of up to 5 boxes. 52 on-device calls (42 `read_box` and 10 `read_boxes_view`) in 4 min 12 s, with no reader failure. All 82 readings came back with `source: 'ON_DEVICE'`.
  - **Result:** 28 boxes auto-accepted, 12 disputed and 2 pending.
  - **Silent errors:** 2, both word boxes on which the two readers agreed on the same wrong word. Sheet 1 B17 "gato" was read "Sato" by both readers and accepted as `sato`. Sheet 2 B18 "rojo" was read "Roo" and "ROO" and accepted as `roo`. They are also the run's 2 `sharedWrongValues`.
  - **Per reader:** `nano:per_box` read 35 of 42 boxes correctly (83%). `nano:boxes_view` read 29 of its 40 readings correctly (72.5%). Average latency: 4.5 s per `read_box` call and 6.4 s per view call.
  - **`choice`:** 2 of the 11 `choice` readings did not match the expected letter (sheet 1 B12 and B13, both from the view and both caused by the shift below). No two readers agreed on a wrong letter.
  - **Run 1 failed R1.** R1 needs 0 silent errors, every reading on the device and at least 80% correct for each local reader. Every reading was on the device and `nano:per_box` reached 83%, but there were 2 silent errors and the view reader stayed at 72.5%.
  - **The shift.** In two slips of sheet 1, B01–B05 and B10–B14 (B10, B12, B13 and B14; B11 is out of scope), each box got its right neighbour's value from `nano:boxes_view`: B01 got B02's 3, B02 got 12, B03 got 48 and B04 got 105, and B10, B12 and B13 got A, C and D. The last box of each slip, B05 and B14, got no view reading; they are the 2 pending boxes. The shift accounts for 7 of the view's 11 wrong readings. This time it ended in disputes, but two neighbouring boxes with the same value would have given a silent error.
  - **Diagnosis, not observation.** The run 1 file does not keep the view's raw answers. The readings are consistent with the view numbering the boxes from 0: under the rule then in place, entry 0 was ignored as out of range and every other entry landed one box to the left. Another explanation gives the same readings: the view skipped the first box and numbered the rest 1..n-1. The new rule below would accept that answer. Run 2 tells them apart. The new schema no longer lets the view answer box 0, and a rejected view now leaves its answers in the failure `detail`. If the shift comes back as accepted readings, the view skipped the first box.
- **Run 2** on 2026-11-16 (21:44–21:49 GMT-3), after adjustment 1 (code at `b824927`). Same recipe, sheets, Chrome and slips as run 1. 52 on-device calls in 4 min 10 s, no reader failure, all 84 readings with `source: 'ON_DEVICE'`. The browser made no request to `googleapis.com` during the run.
  - **Result:** 36 boxes auto-accepted (85.7%), 6 disputed, 0 pending.
  - **Silent errors:** 2, the same two words as in run 1. Sheet 1 B17 "gato" was read "sato" and "Sato" and accepted as `sato`. Sheet 2 B18 "rojo" was read "Roo" and "ROO" and accepted as `roo`.
  - **Per reader:** `nano:per_box` 35 of 42 correct (83.3%), 4.5 s per call on average; the first call took 22.9 s and the median was 4.0 s. `nano:boxes_view` 37 of 42 correct (88.1%), 6.1 s per call, with 0 failed or rejected views.
  - **The shift did not come back.** None of the 10 views was rejected and none gave shifted readings, so run 2 does not tell the two explanations above apart: neither case appeared.
  - **By type.** Word boxes: 8, of which 4 were accepted with the right value, 2 were silent errors and 2 were disputed (sheet 1 B15 "sí", read "cinco" and "Sol", and B18 "rojo", read "bajo" and "fogo"). The other 34 boxes (integer, fraction, decimal, percent and `choice`) had 0 silent errors. Their 4 disputes all had one right reading: sheet 1 B04 48 (49 by `nano:per_box`), sheet 1 B10 3,25 ("3/2S" by the view), sheet 2 B01 7 (4 by `nano:per_box`) and sheet 2 B05 105 ("10s" by `nano:per_box`).
  - **`choice`:** all 12 readings of the 6 `choice` boxes matched the expected letter. Every `choice` box in set A holds a letter, so this run cannot show whether the `choice` schema makes a reader invent a letter for other content.
  - In both word errors, both Nano readers saw the same wrong letters. A second reading by the same model does not catch them.
- **Evidence files:** `eval/results/A-local-2026-11-16-pc.json` (run 1) and `eval/results/A-local-2026-11-16-pc-run2.json` (run 2).
- **Verdict:** fails for `word`, passes for the other types. After run 2, every reading stays on the device and both local readers are above 80%. All the silent errors are in `word`, 2 of 8 word boxes on set A. The integer, fraction, decimal, percent and `choice` boxes had 0 silent errors in 34 boxes and 30 auto-accepted. That sample size admits an error rate of up to about 10%.
- **Design change:** adjustment 1, after run 1 (commit `fix: reject misnumbered box views`). It is the first step of section 10 of the spec: adjust instructions and schemas. For `word` there is no further instruction change. The errors are letters both readers misread the same way, which a prompt cannot fix. Telling the model to prefer real words would also turn a student's misspelling into the right answer. The next steps of section 10 of the spec (another composition of readings, or disabling `word` in the local recipe) are decided in task 12.
  - **Schema.** In `read_boxes_view`, `box` is `{ type: 'integer', enum: [1, …, n] }`, with `n` the number of boxes. These are the positions from left to right, also in the reversed view. The on-device model cache keys on the schema, so there is one cached view model per box count.
  - **Text.** The view prompt now says "Box 1 is the leftmost. Number the boxes from 1 to {n}."
  - **Rule in `readSlip`.** If a view response has a well-formed entry whose `box` is outside `1..n` or repeated, the whole response is a `bad_json` failure, with a `detail` that says which and holds the whole response, and that reader leaves no reading from that call. A shifted numbering invalidates every entry, not only the extra one. A box with no entry still gets no reading from that reader. This replaces the rule of task 7, which ignored out-of-range entries and kept the first of a repeated one.

## R2: Printed slip detection

Risk: the printed slip with two QR codes is detected, rectified and cropped correctly on web and iOS, with photos from the iPhone and the Moto G32. If it is not: larger QR codes or a third one; another QR library on web.

- **What was measured:** pending (task 11).
- **Evidence file:** pending.
- **Verdict:** pending.
- **Design change:** pending.

## R3: Foundation Models on iOS

Risk: on iOS, Foundation Models through Firebase AI Logic works on the iPhone 16, and a guaranteed local session exists without a secondary model. The latency of a note is measured. If not: iOS does not write the note with history and uses the per-group template with the hybrid session.

- **What was measured:** on 2026-11-16, on an iPhone 16 (iPhone17,3) with iOS 26.6.1, with the lab app `ios/TizaLab` and Firebase iOS SDK 12.19.3. Every call went through Firebase AI Logic; the app does not import FoundationModels. The device had network for all three experiments; the run without network is R11.
  - **E1, hybrid session** (system model as primary, `gemini-3.8-flash` as secondary): answered by the system model. `rawResponse.modelVersion` was `apple-foundation-models-system-language-model`, in 1459 ms. No cloud call was made.
  - **E2, local-only session:** it exists. `FirebaseAI.generativeModelSession(model: .systemModel())` creates a session with the system model as its only model, with no secondary. It answered on the device in 3585 ms; this was the first model call after the app was installed.
  - **E3, latency of a note:** 10 runs of the family-note prompt, each in a new local-only session. 10 of 10 answered on the device. Median 1111 ms, maximum 1938 ms, minimum 776 ms.
  - **The ten notes, as a data point about the text and not a verdict:** 2 of the 10 are two sentences long, as the prompt asked (E3-09, E3-10). Three end with a placeholder signature such as "[Tu nombre]" (E3-04, E3-07, E3-08). One states a wrong rule for adding fractions (E3-02), one does not mention the error at all (E3-05), and one writes the fractions as LaTeX markup (E3-07).
- **Evidence file:** `eval/results/ios-models-2026-11-16.json`, ids `E1`, `E2` and `E3-01` to `E3-10`. The `E6-*` and `E7-*` entries in that file come from synthetic slip images made on the Mac to check the app; they are not photos and are not part of R2 or R12.
- **Verdict:** Foundation Models through Firebase AI Logic works on the iPhone 16, and a local-only session exists. Not exercised: what that session does when the system model is unavailable. In the SDK source (`SystemLanguageModel+LanguageModel.swift`, 12.19.3) it throws `GenerativeModelSession.GenerationError.assetsUnavailable` and has no other model to call.
- **Design change:** none required by the latency. One constraint: iOS has to stay on Firebase iOS SDK 12.x, because 13.0.0 removed this API (see "Firebase AI Logic iOS" under SDK differences).

## R4: Free quota

Risk: the free quotas, per minute and per day, cover reading a whole class through the cloud and the judging week with several judges. If not: a per-user limit, a queue with a notice and the recorded reading in the demo. Last resort: billing, only with Emanuel's confirmation.

- **What was measured:** the free-tier limits of project `tiza-e1a49`, read in the Google Cloud console (Gemini API > quotas) on 2026-11-16 and 2026-11-17. They apply per project and per model, so all users and judges share them. They reset at midnight Pacific time (05:00 GMT-3).

  | Model | Requests per day | Requests per minute |
  |---|---|---|
  | `gemini-3.8-flash` (reader A and arbiter in the spec) | 20 | 5 |
  | `gemini-4-hydrogen` | 20 | 5 |
  | `gemini-3.5-flash-lite` (reader B in the spec) | 500 | 15 |

  - The public pricing and rate-limit pages give no per-model free limits for these models. The per-project console is the source.
  - **Slips per day.** The cloud recipe makes one call per reader per slip, plus one arbiter call per disputed box.
    - With the spec's pair, `gemini-3.8-flash` caps the whole project at 20 slips per day, minus arbiter calls.
    - With `gemini-4-hydrogen` as reader A, the cap is also 20.
    - With `gemini-3.5-flash-lite` as both readers, the cap is 250 slips per day and about 7 per minute.
  - **Calls and quota errors in the runs.** The flash-lite run on both sheets made 20 calls in 3 min 10 s, and the run on sheet 1 from the published site made 10 calls in 61 s. Neither got a quota error.
    - On 2026-11-16, `gemini-3.8-flash` answered 429 `GenerateRequestsPerDayPerProjectPerModel-FreeTier` (quota value 20) once the day's calls ran out.
    - On 2026-11-17, `gemini-3.8-flash` and `gemini-4-hydrogen` did not answer within 60 s, on the web and on iOS alike. The console counted 4 requests for that day after the Mac's two timed-out calls and before any call from the PC, so the calls that timed out were counted.
- **Evidence files:** `eval/results/A-cloud-2026-11-17-pc-litelite.json` and `eval/results/A-cloud-2026-11-17-pc-hosted.json` (call counts and durations).
- **Verdict:** fails for the spec's pair. Twenty slips per day for the whole project cannot cover one class of about 30 students, let alone the judging week. With `gemini-3.5-flash-lite` as both readers, the free tier covers about 250 slips per day. Task 12 decides, with Emanuel, which pair to use and whether billing is needed.
- **Design change:** pending (task 12).

## R5: App Check enforced

Risk: enforced App Check works with AI Logic: reCAPTCHA Enterprise on the published web app and a debug token on iOS. If not: debug tokens on web while it is solved.

- **What was measured (web, task 8):** the production build was deployed to Firebase Hosting on 2026-11-16 (`https://tiza-e1a49.web.app`) after a scripted check that the debug token was not in `web/dist`. On 2026-11-17 it was opened in Emanuel's Chrome on the PC. The production build has no debug-token code, and `self.FIREBASE_APPCHECK_DEBUG_TOKEN` was undefined in the page. A wrapper around `fetch` recorded which headers each request carried, without their values.
  - **App Check:** the first cloud call ran reCAPTCHA Enterprise and then `exchangeRecaptchaEnterpriseToken`, which returned 200 in 407 ms. No billing was asked for. Every `generateContent` request carried an `X-Firebase-AppCheck` header.
  - **"Probar nube" (`gemini-3.8-flash`), 09:26 GMT-3:** the request reached the model with the App Check header and got no answer in 60 s (`model_error`, "Timeout has expired."). A rejected App Check token returns 401 or 403 at once, so the wait was on the model side.
  - **A cloud run on sheet 1 from the published site**, with `gemini-3.5-flash-lite` as both readers: 10 calls, all 200 and all with the App Check header, 21 boxes read. The same run is reported under R10.
- **What was measured (iOS, task 10):** pending.
- **Evidence file:** web: `eval/results/A-cloud-2026-11-17-pc-hosted.json` (the run from the published site).
- **Verdict:** web passes. Enforced App Check works with reCAPTCHA Enterprise on the published app, with no debug token and no billing. iOS pending.
- **Design change:** none for the web.

## R9: Independence of the two cloud readings

Risk: the two readings of the cloud recipe are really independent, so they make mistakes on different boxes. If not: other models or other views; as a last resort, verification mode.

- **What was measured:** the spec's pair (`gemini-3.8-flash` + `gemini-3.5-flash-lite`) has not been measured yet: `gemini-3.8-flash` did not answer within 60 s on the morning of 2026-11-17 (see R10). The candidate pair with `gemini-3.5-flash-lite` as both readers was measured on both sheets of set A. It had 0 `sharedWrongValues` and both readers read all 42 boxes correctly.
- **Evidence file:** `eval/results/A-cloud-2026-11-17-pc-litelite.json` (candidate pair).
- **Verdict:** pending for the spec's pair. The candidate pair passes on set A with a caveat. Its two readers are the same model with two views, so they can share a mistake, and a set on which neither reader made any mistake cannot show whether their mistakes are independent. Set B has to show it.
- **Design change:** pending.
- **Observation, 2026-11-16 (a data point, not a verdict):** during the first live check, `gemini-3.8-flash` (reader A and arbiter) answered HTTP 500 "This model is currently experiencing high demand…" after 27 s on a streaming call, and gave no answer within 150 s on a non-streaming call. At the same time, `gemini-3.5-flash-lite` (reader B) answered the same probe (the crop of a handwritten 48) in 3 s and read "48".

## R10: Cloud recipe accuracy

Risk: the cloud recipe meets the reading acceptance criterion. Before this plan there was no measurement of cloud reading at all.

- **What was measured:** on 2026-11-17, the `cloud` recipe without the arbiter, in `/lab/set-a` on Emanuel's Chrome on the PC. Reader A reads the boxes view and reader B the reversed view. The virtual slips are the same as in the local runs, 5 per sheet.
  - **Spec's pair** (`gemini-3.8-flash` + `gemini-3.5-flash-lite`): not measured yet. `gemini-3.8-flash` did not answer within 60 s at 09:26 and 09:41 GMT-3, on the web and on iOS alike, while `gemini-3.5-flash-lite` answered in 3 to 8 s.
  - **Candidate pair: `gemini-3.5-flash-lite` as both readers, both sheets** (09:31–09:34 GMT-3, local development with the debug token, a 5 s pause between slips). 20 calls in 3 min 10 s, no reader failure, all 84 readings `IN_CLOUD`. All 42 boxes were auto-accepted, with 0 silent errors. Both readers read 42 of 42 correctly, at 6.1 s per view call and 8.4 s per reversed-view call on average. The word boxes that Nano misread (sheet 1 B17 "gato", sheet 2 B18 "rojo") were read right by both readers.
  - **The same pair on sheet 1 from the published site** (09:28–09:29 GMT-3, reCAPTCHA Enterprise): 10 calls, 21 boxes, 21 auto-accepted, 0 silent errors, both readers 21 of 21.
  - **Candidate pair `gemini-4-hydrogen` + `gemini-3.5-flash-lite`:** not measured. The first `gemini-4-hydrogen` call did not answer within 60 s (09:35 GMT-3) and the run was stopped.
  - **`choice`:** all 6 `choice` boxes were read right by both readers in every cloud run. As in R1, every `choice` box in set A holds a letter, so set A cannot show whether the `choice` schema makes a reader invent a letter for other content. On 2026-11-16, `gemini-3.5-flash-lite` answered "B" with the `choice` schema on a crop that says 48. Set B has to include `choice` boxes with other content.
- **Evidence files:** `eval/results/A-cloud-2026-11-17-pc-litelite.json` and `eval/results/A-cloud-2026-11-17-pc-hosted.json`.
- **Verdict:** pending for the spec's pair. The candidate pair with `gemini-3.5-flash-lite` as both readers had 0 silent errors on set A, with 42 boxes auto-accepted. That sample size admits an error rate of up to about 7%.
- **Design change:** pending (task 12).
- **Observation, 2026-11-16 (a data point, not a verdict):** during the first live check, `gemini-3.8-flash` (reader A and arbiter) answered HTTP 500 "This model is currently experiencing high demand…" after 27 s on a streaming call, and gave no answer within 150 s on a non-streaming call. At the same time, `gemini-3.5-flash-lite` (reader B) answered the same probe (the crop of a handwritten 48) in 3 s and read "48".

## R11: Offline local inference

Risk: local inference through the SDK works without network with App Check enforced, on web and iOS. If not: the offline scenes of the video are filmed online with the network panel in view.

- **What was measured (web, task 8):** on 2026-11-16 (22:06–22:07 GMT-3), the `local` recipe without the arbiter on sheet 1 of set A (21 boxes, 5 virtual slips), in `/lab/set-a` on Emanuel's Chrome on the PC. The local model was prepared online. Emanuel then set DevTools > Network to "Offline" and started the run himself.
  - **Witness.** Before the run, an in-page sampler started recording two things every 3 s in `localStorage`: `navigator.onLine` and the outcome of a `no-cors` fetch to `https://www.gstatic.com/generate_204`. From 22:05:49 to 22:08:22 every sample was offline and every fetch failed. That span covers the whole run. The tab was online again at 22:08:25, after the JSON had been downloaded. The witness is needed because the page cannot see DevTools' offline setting, and an earlier attempt had gone back online by itself within a minute.
  - **Result:** 26 on-device calls in 1 min 45 s, no reader failure, `error: null`. All 42 readings came back with `source: 'ON_DEVICE'`. 17 boxes were auto-accepted and 4 disputed. There was 1 silent error, sheet 1 B17 "gato" read "sato", the same one as online. `nano:per_box` read 17 of 21 boxes correctly and `nano:boxes_view` 17 of 21. Average latency: 3.6 s per `read_box` call and 5.9 s per view call.
- **What was measured (iOS, task 10):** pending.
- **Evidence files:** web: `eval/results/A-local-2026-11-16-pc-offline.json` (the run) and `eval/results/R11-offline-witness-2026-11-16-pc.json` (the network samples).
- **Verdict:** web passes: on-device reading through the SDK works with no network, with App Check in debug mode in local development. iOS pending.
- **Design change:** none for the web.

## R12: Apple's local reading on the printed slip

Risk: how accurate Apple's local reading is on the printed slip. It does not change the design; it decides which number is published.

- **What was measured:** pending (task 11).
- **Evidence file:** pending.
- **Verdict:** pending.
- **Design change:** pending.

## SDK differences from the plan

Where an SDK name differs from the plan, the SDK's documentation and its installed type definitions win. Each difference is listed here.

### Firebase AI Logic web (task 5)

Installed: `firebase` 13.3.0, `@firebase/ai` 3.1.0, `@firebase/app-check` 0.13.1. Checked against the current docs (context7) and the installed `.d.ts` files.

- **`inferenceSource` values.** `response.inferenceSource` holds the values of the SDK constant `InferenceSource`: `InferenceSource.ON_DEVICE` is `'on_device'` and `InferenceSource.IN_CLOUD` is `'in_cloud'`. The plan and the docs' prose say `"ON_DEVICE"` / `"IN_CLOUD"`. `web/src/ai/firebaseModelClient.ts` compares against the SDK constants and translates them to the plan's labels (`'ON_DEVICE'`, `'IN_CLOUD'`). Any other value, including a missing one, is passed through unchanged and `runTask` rejects it as `route_violation`. The client never fills in a missing source from the requested route.
- **`inferenceSource` in `ONLY_IN_CLOUD`.** The installed SDK sets it in every mode, including `ONLY_IN_CLOUD` (`IN_CLOUD`) and `ONLY_ON_DEVICE` (`ON_DEVICE`). The docs say it exists since JS SDK 12.5.0. No difference; noted because the plan asked.
- **Where the schema goes.** On device it is `onDeviceParams.promptOptions.responseConstraint`, not a field of `createOptions`. In the cloud the field is not called `responseConstraint`: it is `inCloudParams.generationConfig` with `responseMimeType: 'application/json'` plus a schema. We use `responseJsonSchema`, which takes standard JSON Schema, so the registry's schema goes unchanged to both routes (including the `enum` with `''` for `choice`). The alternative, `responseSchema`, takes the SDK's OpenAPI subset (`SchemaRequest` or `Schema.*`), and the hybrid docs' examples use it. `responseJsonSchema` is documented in the installed types (`GenerationConfig.responseJsonSchema`), and the SDK refuses to have both set.
- **System prompt.** In a hybrid mode the SDK ignores top-level `generationConfig` and `systemInstruction` and logs a warning. The cloud system prompt goes in `inCloudParams.systemInstruction`. The on-device system prompt goes in `onDeviceParams.createOptions.initialPrompts` as a `system` message. Same as the plan.
- **Input languages.** `onDeviceParams.createOptions.expectedInputs` and `expectedOutputs` are arrays of `{ type: 'text' | 'image' | 'audio', languages?: string[] }` (`LanguageModelExpected`), the names the plan used. When they are left out, the SDK defaults to English text plus image input and English text output.
- **`initializeDeviceModel`.** It exists on `GenerativeModel` and receives download progress between 0 and 1. It does nothing for a model in `ONLY_IN_CLOUD` mode, so `initDeviceModel` creates its own `ONLY_ON_DEVICE` model (text in `en` and `es`, plus image). In `ONLY_ON_DEVICE` it throws `API_NOT_ENABLED` when the browser reports the on-device model as unavailable. The download is tracked per model instance, and an `ONLY_ON_DEVICE` call on a model that is still downloadable starts the download itself, outside a user gesture. So `initDeviceModel` has to run after a user gesture and before the first on-device read.
- **`ONLY_ON_DEVICE` in a browser without the on-device API goes to the cloud.** The docs say that `ONLY_ON_DEVICE` throws when the on-device model is not available. In the installed SDK that holds only when the browser exposes Chrome's on-device model API: `getGenerativeModel` creates its on-device adapter only if the global `LanguageModel` exists (`chromeAdapterFactory`). Without it, the model has no adapter, so `initializeDeviceModel` returns without error and `generateContent` sends the request to the cloud (`callCloudOrDevice`: no adapter means cloud). The cloud model is the hybrid default, `gemini-3.5-flash-lite`, with no system prompt or schema, and the response is labelled `in_cloud`. `runTask` would reject that answer as `route_violation`, but by then the image has left the device and quota is spent. For an `individual` task, that would break the privacy rule. Tiza's code never touches `LanguageModel`; this describes the SDK's own check.
  - **Guard.** `web/src/ai/deviceGuard.ts` (`assertOnDeviceAdapter`) checks that the SDK's `GenerativeModel` has its on-device adapter (the internal field `chromeAdapter`). `generate` on the `on_device` route and `initDeviceModel` call it before any inference call. Without the adapter they throw, so the on-device request is never sent, and "prepare the local model" reports the failure instead of a false success.
  - **Fails closed.** If a future SDK renames or drops that internal field, every on-device call fails with a message that says so; none goes to the cloud. Because the guard reads an internal field, `firebase` is pinned to exactly `13.3.0` in `web/package.json`. Re-check this behaviour before upgrading.
- **Image parts.** In `@firebase/ai` 3.x the TypeScript part types carry a `type` discriminant: `{ type: 'inlineData', inlineData: { mimeType, data } }` (base64 data). On device, the SDK accepts only `image/jpeg` and `image/png`. The client sends the `Blob` with its own type and throws, without calling the model, for any other type.
- **On-device sessions.** Every on-device request opens a new Chrome session. The SDK destroys the previous session only within the same `GenerativeModel`, and it fixes the on-device system prompt (`createOptions.initialPrompts`) and schema (`promptOptions.responseConstraint`) when the model is created; no per-request option can change them. So the client keeps one on-device model per combination of input languages, image presence, system prompt and schema, and reuses it. At most one session per combination stays alive, not one per call. In a reading run that means plain `read_box`, `read_box` for `choice`, and one `read_boxes_view` model per box count, because the view's schema lists the box numbers: a set A run (slips of 5 and 4 boxes) keeps up to four.
  - **One on-device call at a time.** Because the SDK destroys a model's previous session when the next request on it starts, two overlapping requests on one model make all but the last fail. The client therefore queues on-device calls: one queue per client, across all models, so two sessions also never compete for the GPU during a measurement. Each call waits until the previous one settles, fulfilled or rejected.
  - **Consequence for latency.** The `ms` that `runTask` reports for a queued call includes its wait in the queue. Latency is measured with calls made one after another (task 7 already runs them that way).
- **Cloud request timeout.** `RequestOptions.timeout`, the third argument of `getGenerativeModel`, defaults to 180 s in the SDK. Every cloud model gets `CLOUD_TIMEOUT_MS` = 60 000 ms (exported from `web/src/ai/firebaseModelClient.ts`). When it expires, the SDK aborts the request and throws, and `runTask` turns that into `model_error`. On-device calls have no such timeout.
- **Default cloud model in hybrid mode.** Without `inCloudParams`, a hybrid model uses `gemini-3.5-flash-lite`. It does not matter here: on-device calls use `ONLY_ON_DEVICE`, and cloud calls always name their model.
- **App Check.** `initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(siteKey), isTokenAutoRefreshEnabled: true })` and `self.FIREBASE_APPCHECK_DEBUG_TOKEN` (`true` or a token string, set before `initializeAppCheck`) match the plan. With `true`, the SDK reuses the token stored in the browser's IndexedDB or creates one; with a string, it uses that string. The console output differs from the docs (`AppCheck debug token: "<token>". You will need to safelist it…`). In debug mode, every `initializeAppCheck` in `@firebase/app-check` 0.13.1 logs `Firebase App Check debug token: <token>`, also when the token is a fixed string (seen live on 2026-11-16). When it creates a new token, it also logs a longer message with a link to the project's App Check page and a `firebase appcheck:debugtokens:create` command.
- **The debug token name in production builds.** The App Check SDK itself reads the global `FIREBASE_APPCHECK_DEBUG_TOKEN`, so that name is always in a production bundle that includes App Check. The production check therefore looks for the token value and for an assignment to the global, and confirms that every remaining occurrence of the name comes from the SDK.

### `qrcode`, Vite and react-router (task 4)

- **`qrcode`.** `QRCode.create(text, { errorCorrectionLevel: 'M' })` matches the plan, but `modules.get(row, col)` returns a number (`0` or `1`), not a boolean (docs and `@types/qrcode`: `get(row: number, col: number): number`). `web/src/lab/qr.ts` converts it with `=== 1`.
- **create-vite / Vite.** `npm create vite` (create-vite 9) ships the `react-ts` template with oxlint instead of ESLint, on Vite 8.
- **react-router.** Version 8 has no `react-router-dom` package. `BrowserRouter`, `Routes`, `Route` and `Link` are imported from `react-router`.

### `zxing-wasm` (task 6)

Installed: `zxing-wasm` 3.1.7 (zxing-cpp commit `f19f7c6e`). Checked against the current docs (context7) and the installed `.d.ts` files.

- **Entry point.** The plan says `readBarcodes` from `zxing-wasm`. The package root is the full build (reader and writer, `zxing_full.wasm`). `web/src/imaging/detectQr.ts` imports `readBarcodes` and `prepareZXingModule` from `zxing-wasm/reader`, the reader-only build with its own `zxing_reader.wasm` (947 kB). Same API.
- **Where the `.wasm` comes from.** By default, a production build of the library fetches the `.wasm` at run time from `https://fastly.jsdelivr.net/npm/zxing-wasm@3.1.7/dist/reader/zxing_reader.wasm` (its default `locateFile`). The docs say to call `prepareZXingModule({ overrides: { locateFile } })` before the first read. Their example imports the file through the package subpath `zxing-wasm/reader/zxing_reader.wasm` with an esbuild `file` loader. With Vite the same subpath takes `?url`: `import readerWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'`. Vite copies the file into `dist/assets/` and the override returns that URL for any `.wasm` path. The library's default, with the `jsdelivr` URL, stays in the bundle as dead configuration: the override replaces it before any read.
- **Types need `@types/emscripten`.** The library's `.d.ts` files use the global `EmscriptenModule` from `@types/emscripten` (one of its peer dependencies) without a reference directive. `tsconfig.app.json` limits `types` to `vite/client`, so `EmscriptenModule` was unresolved and the `locateFile` parameters were implicitly `any`. `detectQr.ts` adds `/// <reference types="emscripten" />`.
- **Options.** "QR only" is `formats: ['QRCode']`. That is the canonical name. The docs' examples still show `'QR_CODE'`, which is a deprecated alias. `'QRCode'` is the whole QR family: Model 1, Model 2, Micro QR and rMQR. Tiza's own payload check rejects anything that is not a Tiza QR. "Exhaustive search" is `tryHarder: true`, which is also the default. "Several symbols" is `maxNumberOfSymbols`: the default is 255 and the code sets it explicitly. The other defaults are kept: `tryRotate`, `tryInvert` and `tryDownscale` on, and the `LocalAverage` binarizer.
- **Input.** `readBarcodes` takes a `Blob`, `ArrayBuffer`, `Uint8Array` or `ImageData`. The code passes an `ImageData` built on the photo's own RGBA bytes, without a copy, and the library converts it to grayscale.
- **`position` is an object, in symbol order.** `ReadResult.position` is `{ topLeft, topRight, bottomRight, bottomLeft }`, not an array. `detectQrs` turns it into `[TL, TR, BR, BL]`. The docs and types do not say whether the names refer to the symbol or to the image. Measured on 2026-11-16 with zxing-wasm 3.1.7, they refer to the symbol. The measurements used a synthetic QR in Node (0°, 90° and 180°) and a whole rendered slip in Chrome (0° and 180°):
  - Upright, `topLeft` is the image's top-left corner of the symbol.
  - Rotated 180°, `topLeft` is at the image's bottom-right and `rotation` is 180.
  - Rotated 90° clockwise, `topLeft` is at the image's top-right and `rotation` is 90.

  zxing-cpp derives `rotation` from these same four points, which only works if they follow the symbol. The corners lie on the outer edge of the symbol (without the quiet zone), in pixel-edge coordinates: pixel `i` covers `[i, i + 1)`. A symbol drawn over pixel columns 60 to 227 reports `x` = 60 and 228. `warpRegion` samples pixel centres at `i + 0.5` to match.
- **Duplicates.** The docs do not say whether one symbol can come back twice, for example from the downscaled or inverted passes. `dedupeDetections` keeps the first of two results that have the same text and whose centres are less than half a side apart. No duplicate was seen in the synthetic tests.

### Firebase AI Logic iOS (task 10)

Installed: `firebase-ios-sdk` 12.19.3 (products `FirebaseAILogic`, `FirebaseAppCheck`, `FirebaseCore`), built with Xcode 26.2 and Swift 6.2.3. Checked against the current docs (context7 and the live hybrid page for iOS) and the checked-out SDK source.

- **The hybrid API does not exist in 13.x.** Firebase iOS SDK 13.0.0 (2026-10-07) removed `GenerativeModelSession`, `SystemLanguageModel`, `HybridModel` and their protocols. Its changelog says to use `GeminiLanguageModel` with Apple's Foundation Models framework instead. In 13.x that leaves no way to reach the system model through Firebase: the app would have to call FoundationModels itself, which this plan forbids. `GeminiLanguageModel` also needs Swift 6.4 or later to compile, and Xcode 26.2 ships Swift 6.2.3. The latest release when this was written was 13.2.0 (2026-11-13).
  - **Pin.** `ios/TizaLab` requires `firebase-ios-sdk` from 12.13.0 up to the next major, which resolves to 12.19.3 (2026-10-22). This satisfies the plan's "12.13.0 or later" and keeps the hybrid API.
  - **The docs still describe the 12.x API.** The hybrid page for iOS (`firebase.google.com/docs/ai-logic/hybrid/ios/get-started`, read on 2026-11-16) documents `HybridModel` for "SDK v12.13.0+", calls the feature Experimental, and does not mention the removal in 13.0.0.
- **Module name.** The Swift module and package product are `FirebaseAILogic` (`import FirebaseAILogic`). The older `FirebaseAI` name was renamed in 12.5.0.
- **Creating the sessions.** The app uses the SDK's provider factories: `ai.generativeModelSession(model: .hybridModel(primary: .systemModel(), secondary: .geminiModel(name:)))` for the hybrid session and `ai.generativeModelSession(model: .systemModel())` for the local-only one. The docs' sample builds the hybrid model as a value, `HybridModel(primary: FirebaseAI.SystemLanguageModel.default, secondary: ai.geminiModel(name:))`; that form was not tried.
- **No FoundationModels type is needed.** The system model is named with the SDK's own `FirebaseAI.SystemLanguageModel`. The SDK calls FoundationModels internally.
- **Which model answered.** `response.rawResponse.modelVersion`, as in the docs. For the system model the value is the constant `apple-foundation-models-system-language-model`.
- **Local-only is a single-model session, not a mode.** There is no `ONLY_ON_DEVICE` flag on iOS. A session with one model only ever uses that model. Unlike the web SDK, there is no default cloud model behind it.
- **Cloud timeout.** `RequestOptions(timeout:)` defaults to 180 s. The app passes 60 s to every cloud model, the same ceiling as the web client.
- **App Check debug token.** `AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())` before `FirebaseApp.configure()`, as in the docs. On the device the SDK logged the token as `[AppCheckCore][I-GAC004001] App Check debug token: '<token>'` without the `-FIRDebugEnabled` launch argument that the SDK header says is needed. The app also reads it with `AppCheckDebugProvider(app:)?.currentDebugToken()` and shows it on screen.
- **`TizaCore` tools version.** Declaring `.iOS(.v26)` needs `swift-tools-version: 6.2`; `.v26` does not exist in PackageDescription 6.0.

### Vision (task 10)

- **OCR languages.** `VNRecognizeTextRequest.recognitionLanguages` is set to `es-ES` and `en-US`, the identifiers Vision lists, not the bare `es` and `en` of the plan.
- **QR corner order.** On synthetic slip images (not photos) run on the iPhone 16, `VNBarcodeObservation.topLeft`, `topRight`, `bottomRight` and `bottomLeft` followed the symbol's own orientation: the same slip upright, upside down and turned 90 degrees gave the same five crops in the same order. Real photos are measured in task 11.
