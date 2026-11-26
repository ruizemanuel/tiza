# Tiza

Tiza reads the handwritten answers on paper exit tickets, so that before the next class a teacher knows which students made which mistake and what to do with each group.

**The device reads, the cloud thinks, the code decides.**

- App: https://tiza-e1a49.web.app. Try it without an account at [/demo](https://tiza-e1a49.web.app/demo).
- Video (2 minutes): https://youtu.be/mUoQYJ77eZE
- iPhone app: how to build and run it is in [`ios/README.md`](ios/README.md).

Tiza has two apps on one Firebase project, and all their AI goes through Firebase AI Logic. The web app (React) uses Gemini Nano in Chrome and Gemini models in the cloud. The iPhone app (SwiftUI) uses Apple's Foundation Models on the device and Gemini in the cloud. Both have an English and a Spanish interface.

Every number below names its sample and points to its source: a result file or, for a measurement without one, its section of `docs/startup-validations.md`. The measurements and their methods are in [`docs/startup-validations.md`](docs/startup-validations.md). The sets are described in [`eval/README.md`](eval/README.md).

## The problem and the loop

An exit ticket is 3 to 5 short questions at the end of a class. It helps only if the teacher reads it before the next class. Tiza is designed for math teachers of grades 4 to 8 who work on paper, with 30 to 40 students per class and an unreliable school connection. A written answer shows how a student went wrong, which a bubble does not: 2/5 for 1/2 + 1/3 means adding the numerators and the denominators.

1. **Prepare (cloud).** The teacher gives a topic, a grade and a language. A cloud model drafts 4 or 5 questions, each with an answer type and its correct answer. It also drafts the ticket's misconceptions and an error map: which predictable wrong answer reveals which misconception. The teacher edits and approves. Nothing prints without approval.
2. **Print (web).** One slip per student, three per A4 sheet. Two QR codes on each slip carry the ticket and the seat number, never the name, and serve as registration marks. The name is printed locally.
3. **Capture (phone or computer, also offline).** The iPhone app, the browser's camera, or a file upload. The app straightens the photo, crops the answer boxes and builds the boxes view. Offline, the slip waits in Firestore's local cache, and the Capture page already counts it: "12 of 14 handed in." (from the code; offline capture was not part of the measurements)
4. **Read (hybrid).** Each box gets two independent readings: Gemini Nano twice on a computer with Chrome, or two different Gemini models in the cloud. A value is accepted only when both agree.
5. **Review (one tap).** The boxes that were not settled reach the teacher, grouped by question: "What does it say?", with the readings as buttons.
6. **Diagnose (code, and the cloud for the unforeseen).** Code compares each value with the correct answer and the error map, and puts each student in one group. Wrong answers that the map did not foresee go to a cloud model as anonymous text, and the model suggests a misconception. The teacher confirms, changes or rejects each suggestion. Each answer count of a question opens the crops behind it ("Show the answers"), as long as the images are kept: at least 7 days by default after the slip is resolved.
7. **Act.** A reteach plan for each group (cloud), a note for each student (on the device only), and a message for the families (on the device, or in the cloud if there is no local model).

## Hybrid by measured capability

This is the routing table of the design. The reading routes follow what was measured on each platform, and the student note is written only on the device and stored encrypted: no cloud model sees it.

| Task | Computer with Gemini Nano | iPhone | Browser without a local model | Why |
|---|---|---|---|---|
| Write the ticket and its error map | Cloud | — | Cloud | Pedagogical judgement. The model gets the topic, the grade and the language. |
| Read the slips | **On the device**: the local recipe, Nano + Nano | Cloud, or wait for the computer | Cloud, or wait for the computer | See the table below. |
| Third reading of a disputed box | Cloud, the box's crop only, if images may go to the cloud | — | — | It only orders the teacher's options. The automatic tiebreak is off and was not measured. |
| Compare with the error map | Code | Code | Code | Deterministic. |
| Classify unforeseen wrong answers | Cloud, anonymous text | — (shows the suggestions) | Cloud | Judgement. |
| Note for each student | **On the device only** (Nano) | **On the device only** (Foundation Models) | A template per group, written in the cloud without names; the device fills in each name | No cloud model sees a student. |
| Message for the families | On the device, else the cloud | On the device, else the cloud | Cloud | Anonymous text: any route is allowed, and the label says which one ran. |
| Reteach plan | Cloud | — (shows the plan) | Cloud | Generation quality. The model gets group sizes and errors, never students. |

**What was measured for reading.** "Accepted" means accepted without the teacher. A silent error is an accepted value that differs from what was written.

| Reader | Set A: 42 boxes, 2 adults, grid paper | R2: 120 rows (30 written boxes × 4 photos), 1 adult, printed slip | Set B `medir`: 540 rows (130 written boxes, 5 blank), 1 adult, printed slip | Used for |
|---|---|---|---|---|
| Gemini Nano on each box + Nano on the boxes view (Chrome on a Windows PC) | 36 accepted; 2 silent errors, both `word` ([file](eval/results/A-local-2026-11-16-pc-run2.json)) | 112 accepted; 2 silent errors ([file](eval/results/R2-web-local-2026-11-17.json)) | 358 accepted (66.3%); 12 silent errors in 4 boxes ([report](eval/results/B-report-2026-11-24.md)) | The local recipe. `word` boxes always go to review. |
| `gemini-3.1-flash-lite` on the boxes view + `gemini-3.5-flash-lite` on the reversed view (cloud) | 41 accepted; 0 silent errors ([file](eval/results/A-cloud-2026-11-21-pc-lite31-lite35.json)) | 119 accepted; 0 silent errors ([file](eval/results/R2-cloud-2026-11-21-pc-lite31-lite35.json)) | 373 accepted (69.1%); 3 silent errors in 2 boxes, with the improper-fraction rule added after this measurement (10 before it; see [Evidence](#evidence)) ([report](eval/results/B-report-2026-11-24.md)) | The cloud recipe. |
| Apple Vision OCR (iPhone 16) | not measured | 93 of 120 correct (77.5%), single readings ([file](eval/results/R12-ios-2026-11-17.json)) | not measured | Not used. |

Set A and R2 are counted with the rules of the lab when they were run (16 to 21 Nov); under the current local recipe, their word boxes go to review. Set B is counted with the product's rules of 24 Nov.

- **Apple Vision on the iPhone:** 77.5% on the printed slip, and it returned nothing for 18 of the 24 single-character boxes, so it could not be a second local reader ([R12](docs/startup-validations.md#r12-apples-local-reading-on-the-printed-slip)). It was not measured again with set B. Vision OCR is not used to read answers (Vision only finds the QR codes), and the iPhone reads slips in the cloud.
- **Foundation Models on the iPhone:** a student's note to the family, through Firebase AI Logic on an iPhone 16 with a local-only session, was written on the device 10 times out of 10, with a median of 1366.5 ms, about 1.4 s ([R3](docs/startup-validations.md#r3-foundation-models-on-ios), [file](eval/results/ios-models-2026-11-17.json)).
- **Offline:** with the network off, the web's local recipe read set A sheet 1 with all 42 readings on the device (in local development), and both iPhone sessions answered on the device ([R11](docs/startup-validations.md#r11-offline-local-inference)).

**Explicit routes, no silent fallback to the cloud.** Reading calls ask for "only on device" or "only in cloud", never "prefer on device". When a local call fails, the slip goes back to the queue and the router decides again. In a browser without Chrome's on-device API, the installed web SDK would send an `ONLY_ON_DEVICE` request to the cloud. Tiza checks for the SDK's on-device adapter before each on-device call and fails closed ([`web/src/ai/deviceGuard.ts`](web/src/ai/deviceGuard.ts)). The student note is an `individual` task: its only route is the device, and `assertRouteAllowed` refuses any other ([`shared/src/tasks/registry.ts`](shared/src/tasks/registry.ts)).

**Source label.** Every AI output carries a label: "On a device", "In the cloud", or, in the demo only, "Recorded reading". Opening it shows "Why this route" and "What was sent". A saved output shows on all the teacher's devices, so "On a device" does not say which one.

## How a value is accepted

A box is read twice, independently. Its value is accepted only when the two readings agree after normalization: for example, `3,25` and `3.25` are the same decimal. The rules are in [`shared/src/reading/consensus.ts`](shared/src/reading/consensus.ts), with the same JSON vectors on the web and on iOS.

- **The two readings.** In the local recipe, Nano reads each box's crop on its own, and then reads the boxes view: all the boxes of the slip in one image, in one call. In the cloud recipe, `gemini-3.1-flash-lite` reads the boxes view and `gemini-3.5-flash-lite` reads the reversed view: the same box crops in reverse order, without position labels. The model names and their fallback lists come from Remote Config. The readers get only each box's answer type, never the question or the correct answer.
- **Blank.** If both readings are blank, the box is blank.
- **When the readings agree, the box still goes to the one-tap review if:**
  - **`word` in the local recipe:** a word box with a Nano reading is never accepted on its own. The teacher confirms or corrects Nano's reading with one tap. On set A, both Nano readings agreed on the same wrong word in 2 of the 8 word boxes ("gato" read "sato", "rojo" read "roo"). The cloud recipe may accept words: in set B `medir` it accepted 32 of 52 word rows, with no error.
  - **A printed border shows in the crop.** A box whose crop shows a printed border goes to review, whatever the readings say. A photo whose printed boxes could not be lined up sends all its boxes to review.
  - **The same model read both times.** In the cloud recipe, the two readings must come from different models. If the fallback lists leave both on one model, the box stays "Pending, retrying" until another model reads it. It goes to review if the retries run out. Nano + Nano is allowed, because the two readings use different views.
  - **An improper fraction without a whole part:** N/D with N ≥ D and N of two digits or more, such as 81/2. In set B both cloud models read mixed numbers such as "8 1/2" as "81/2". The rule was added on 24 Nov, after set B was measured (see [Evidence](#evidence)).
- **When they disagree,** the box is disputed and goes to review. In the local recipe, when images may go to the cloud, a third cloud reading of the box's crop puts its answer first among the options. It accepts nothing: `arbiter_auto_accept` is `false`.
- **When a call fails,** it gives no value. A cloud call has a 60 s deadline. A reading is tried up to 4 times, after waits of 1, 4 and 15 minutes, along its fallback list. Meanwhile the box shows "Pending, retrying". When the retries run out, it goes to review with the readings it has. No box is ever accepted on one reading.
- **The one-tap review** shows the crop, "What does it say?", the readings as buttons, "Other…", "Blank" and "Illegible". The results page counts, under "How this ticket was read", the boxes accepted by two readings, those reviewed by the teacher, and the calls by route.

## Privacy by architecture

The rule: cloud models see answer boxes and groups, never students.

- **Models see only answer boxes.** The boxes view holds only the answer boxes and their position numbers: no question, no QR code, no seat number, no name. A model gets the boxes view, the reversed montage of its crops, or the crop of one box. The photo stays on the device that took it. Firestore gets the crops and the two views. When an app of the teacher opens, it gives each slip whose boxes are all resolved a deletion date `retention_days` days later (7 by default), and deletes the images whose date has passed ([`web/src/data/retention.ts`](web/src/data/retention.ts)). There is no Firestore expiry (TTL) policy: it would need a timestamp field.
- **The names are encrypted.** The roster (seat number to name) is encrypted on the device with the class key (AES-256-GCM) before it is saved. Notes that contain a name are encrypted with the same key. The key goes from the computer to the phone through a QR code on the screen ("Show the link code"), or through a recovery code that the teacher prints or copies by hand. It never reaches Firebase. In the live check between the web and the iPhone, no key appeared in Firestore ([R7](docs/startup-validations.md#r7-roster-encryption-between-web-and-ios)).
- **The cloud never sees a student.** Each AI task has a privacy class in the task registry ([`shared/src/tasks/registry.ts`](shared/src/tasks/registry.ts), ported to TizaCore). Classification gets the answers as text, without seat numbers or names. The reteach plan gets the size and the error of each group. The family message gets a summary of the class without names. If a question or an error of the ticket contains the name of a student of the class, nothing is sent.
- **"Only my devices"** is a setting that sends no image to a cloud model. A project-wide Remote Config switch, `cloud_images_enabled`, does the same for every app.
- On the free tier (the unpaid Gemini Developer API quota, which Tiza uses), [Google's terms](https://ai.google.dev/gemini-api/terms) let it use what is sent to its models, and their answers, to provide, improve and develop its products, and human reviewers may read them. The terms ask not to send personal information. For users in the EEA, Switzerland and the UK, the paid-service data terms apply instead. That is why what is sent is anonymous by construction, and why "Only my devices" exists.

## Try it (judges)

1. Open https://tiza-e1a49.web.app/demo and choose "Try Tiza without an account". A guest session opens, with a sample class of 14 students with fictional names and an approved ticket on adding and comparing fractions. You land on the ticket's Capture page.
2. Choose "Use sample photos". The 12 slips were filled in by hand and photographed beforehand. They go through the same steps as your own photos.
3. Read:
   - **Without Gemini Nano** (a browser without the on-device model): the slips are read in the cloud, labelled "In the cloud".
   - **With Gemini Nano** (Chrome on a desktop, with the on-device model available): on the Read page, choose "Turn on reading on this device" before step 2. The slips are read on the device, labelled "On a device". A disputed box also gets a third reading in the cloud, which only orders the options you review.
4. Then open Review, Results and Act. You can also write a new ticket, or capture photos of your own printed slips.

**When the demo shows "Recorded reading".** The recorded reading holds two cloud readings of each box of the 12 sample photos, taken earlier ([`web/public/demo/recorded.json`](web/public/demo/recorded.json)). A sample slip gets it, instead of a live cloud reading, when:

- you have used your 80 cloud calls of the day (`demo_daily_call_limit` in [`remoteconfig.template.json`](remoteconfig.template.json)); the cloud then waits until the next day;
- the project's shared daily quota answers 429;
- one of the slip's cloud readings has failed twice with a model error the last time, or has run out of retries;
- the demo cannot count its cloud calls: after 3 failed counts in a row that are not a network cut, the cloud pauses for 10 minutes.

Your own photos never get it. Past the daily limit or during that pause, what they need from the cloud waits; with Nano turned on, the device keeps reading them. When the cloud fails, they keep retrying, and go to review when the retries run out. The demo counts every cloud call, and the cloud recipe makes one call per reading per slip.

**Languages.** English and Spanish: "Language" on the sign-in page and in Settings. The sample class is in English. Generated tickets use the language of the class.

**The iPhone app** cannot be installed by a judge: there is no paid Apple developer account. It is shown in the video, and [`ios/README.md`](ios/README.md) explains how to build it with your own Firebase project.

## Evidence

| Set | Sample | Writing | Result | File |
|---|---|---|---|---|
| A | 42 boxes: 2 worksheets × 21 boxes in scope, with the same 21 expected answers | 2 adults, by hand, on grid paper with hand-drawn boxes (not the printed slip). Sheet 2 is private. | Nano, local recipe (2026-11-16): 36 accepted, 2 silent errors, both `word` (2 of the 8 word boxes). The other types: 0 silent errors in 34 boxes, 30 of them accepted. Cloud pair (2026-11-21): 41 accepted, 1 disputed, 0 silent errors. | [Nano](eval/results/A-local-2026-11-16-pc-run2.json), [cloud](eval/results/A-cloud-2026-11-21-pc-lite31-lite35.json) |
| R2 | 24 photos of 6 printed slips: 30 written boxes, each in 4 photos (iPhone 16 and Moto G32, good and poor light), 120 rows | 1 adult (the author), pencil and pen | Detection, seat and rectification: 24 of 24 on the web and on iOS. With the refined fit (web), 19 of 24 photos have every measured box edge within 1.0 mm and no printed border in a crop. Nano: 112 accepted, 2 silent errors. Cloud pair (2026-11-21): 119 accepted, 1 disputed, 0 silent errors. Apple Vision OCR: 93 of 120 correct (77.5%). | [batch](eval/results/R2-web-lote-2026-11-17.json), [Nano](eval/results/R2-web-local-2026-11-17.json), [cloud](eval/results/R2-cloud-2026-11-21-pc-lite31-lite35.json), [Vision](eval/results/R12-ios-2026-11-17.json) |
| B, `medir` | 27 printed slips × 4 photos: 540 rows, 130 written boxes and 5 blank | 1 adult (the author), by hand: pencil and pen; print, cursive, hurried and non-dominant hand | With the product's rules of 24 Nov, including the improper-fraction rule added after this measurement (see the notes). Rows accepted, and silent errors: cloud 373 (69.1%), 3; Nano + Nano 358 (66.3%), 12; Nano + cloud (the local recipe with reading 2 in the cloud) 317 (58.7%), 4. Written boxes with an accepted row: 123, 106 and 105 of 130. | [report](eval/results/B-report-2026-11-24.md) ([JSON](eval/results/B-report-2026-11-24.json)), runs: [local](eval/results/B-local-2026-11-23-pc.json), [cloud](eval/results/B-cloud-2026-11-24-pc.json) |
| B, `ajuste` | 13 printed slips × 4 photos: 260 rows, 62 written boxes and 3 blank | The same, plus marker | With the same rules, 0 silent errors in all three recipes: cloud 190 rows (73.1%), 58 written boxes; Nano + Nano 162 (62.3%), 45; Nano + cloud 149 (57.3%), 48. Before the improper-fraction rule, the cloud recipe had 4 silent errors here. | [report](eval/results/B-report-2026-11-24.md), [before the rule](eval/results/B-report-2026-11-24-before-improper-fraction.json) |
| D, the demo class | The 12 sample photos of ticket `DEM00001`: 60 boxes | 1 adult (the author): pencil, pen and marker | Read in the cloud through the product (2026-11-21): 58 accepted, 2 blank, 0 to review; all 60 match the protocol. This reading is the demo's recorded reading. | [recorded reading](web/public/demo/recorded.json), [protocol](eval/sets/D/protocol.json) |
| iOS captures, read on the web | 14 slips of `DEM00001`: 10 printed slips captured by the iPhone 16, 2 sample photos, 2 empty slips captured from a screen | 1 adult (the author) | The web read them with Nano: 56 accepted, 5 blank, 9 to review (the 9 include the 2 screen slips). No silent error in Nano's readings of slips 1 to 12. | No file: logs and Firestore reads ([doc](docs/startup-validations.md#cross-platform-reading-plan-3)) |
| iOS reading in the cloud (R5) | The 12 sample photos, captured again on the iPhone 16: 60 boxes | 1 adult (the author) | Read in the cloud from the iPhone, with App Check's debug provider: 52 accepted, 2 blank, 6 to review, 0 silent errors. | No file: device log and Firestore reads ([R5](docs/startup-validations.md#r5-app-check-enforced)) |
| C, synthetic | 40 printed slips × 1 photo, generated in memory: 200 rows, 180 written `integer` boxes and 20 blank | Single EMNIST digits from NIST SD19 (many writers), composed by code; not handwriting on paper | Rows accepted, and silent errors: cloud 190 (95.0%), 0; Nano + Nano 164 (82.0%), 1; Nano + cloud 173 (86.5%), 0. Written boxes with an accepted row: 170, 148 and 154 of 180. With 0 silent errors, the rule of three admits up to about 1.8% (cloud) and 1.9% (Nano + cloud). | [report](eval/results/C-report-2026-11-24.md) ([JSON](eval/results/C-report-2026-11-24.json)), runs: [local](eval/results/C-local-2026-11-23-pc.json), [cloud](eval/results/C-cloud-2026-11-24-pc.json) |

Notes on reading these numbers:

- **Set A and R2** are counted with the rules of the lab when they were run (16 to 21 Nov); under the current local recipe, their word boxes go to review.
- **The improper-fraction rule came after set B.** It was added on 24 Nov, after set B was measured, because of set B's own cloud errors, and the report applies it to the same readings, with no new calls. Before it, the cloud recipe accepted 380 of 540 rows in `medir` (70.4%) with 10 silent errors in 5 boxes, and had 4 silent errors in 1 box in `ajuste` ([file](eval/results/B-report-2026-11-24-before-improper-fraction.json)). The local recipes did not change.
- **Rule of three.** "0 silent errors in N accepted admits up to about 3/N": it is the 95% upper bound on the error rate when none is seen, taking the boxes as independent. On set A, Nano's 0 silent errors outside `word` in 30 accepted boxes admit up to about 10%. In set B `ajuste`, the cloud recipe's 0 silent errors in 58 written boxes would admit up to about 5.2%, but that 0 comes after a rule made from set B's errors, so it is not a held-out figure. Rows of one box in several photos are not independent, so set B counts written boxes. Set B `medir` has no such bound: every recipe had silent errors there.
- **Nano's 2 silent errors on R2.** In box 3 of slip 6, "10,1" was read "10,7" by both Nano readers, on 2 of its 4 photos (the poor-light ones); the handwritten 1 has a hook. On the other two photos, the readers disagreed. The `word` rule does not cover this error. Set B then measured the local recipe ([R2](docs/startup-validations.md#r2-printed-slip-detection)).
- **R5 on iOS.** App Check with the debug provider: the first model answer to a call from the iPhone app came on 2026-11-23 at 00:22:37 UTC, from `gemini-3.1-flash-lite`, in 2941 ms. In that run, the one call that hit the 60 s limit was retried and answered. App Check enforcement was not read in the console that day. On the web, App Check uses reCAPTCHA Enterprise: the token exchange answered 200 in 407 ms, and 10 calls from the published site all answered 200 with the App Check header ([R5](docs/startup-validations.md#r5-app-check-enforced)).
- **iOS sends to review the photos it cannot refine.** TizaCore ports the web's refined crop fit. On the web's batch of 184 photos it gave the same result on 175. The other 9 are iPhone photos (Display P3) whose JPEG decoding differs, with a worst corner 3.012 mm off ([file](eval/results/DB-crops-ios-parity-2026-11-22.json)). On a photo that iOS does not refine, every box is flagged by its crop and goes to review: in the R5 run, those were the 5 boxes of seat 10. In set B, iOS refined 151 of 160 photos, as the web did, and the two differ on 2 photos.
- **Box crops in set B.** In the 151 photos the web refined, 692 boxes were cropped from their own printed edges and 63 from the slip's fit, and no crop was flagged for a printed border. The 9 photos that were not refined sent all their boxes to review.
- **Independence of the cloud pair in set B.** 14 rows (6 boxes) have both cloud readings equal and wrong. Both models see the same crops, so a crop that looks like another value can fool both.
- **Call failures.** In set B, 2 of 960 local calls and 29 of 320 cloud calls failed (26 of them `gemini-3.1-flash-lite`). A failed call left its boxes pending, never wrong. The lab does not retry a failed call; the product does.

## Limits

- **One writer on the printed slips.** R2, set B and set D were written by one adult, the author. Set A adds a second adult, on grid paper.
- **No children's handwriting** was measured. Nothing here is a claim about it.
- **Set C is synthetic.** It adds many writers only as single printed-slip digits composed by code, integer boxes only; it says nothing about children's handwriting, fractions, decimals, percentages or words, or about real paper and cameras.
- **The acceptance criterion is not met.** The design asks for 0 silent errors among accepted values in set B `medir`. The recipes had 12 (Nano + Nano), 4 (Nano + cloud) and 3 (cloud). Two boxes fool every reader, and in the photos the written glyphs look like what the readers read (["Set B (plan 4)", "The silent errors"](docs/startup-validations.md#set-b-plan-4)):
  - N23-C3, "3,61": the final 1 has a long hooked flag and reads as 7. It was read "3,67" in 14 of its 15 readings across both runs.
  - N35-C4, "77%": the first 7 has a closed top and reads as 9. Nano read "97%" in 8 of 8 readings, `gemini-3.1-flash-lite` in 2 of 3, and `gemini-3.5-flash-lite` in 1 of 4.
  - Both slips were written in pen, in a hurry. No composition of these readers removes these two errors. Sending every decimal and percentage to review would cut the cloud recipe's acceptance in `medir` from 69.1% to about 46%.
  - With reading 2 in the cloud, the local recipe had 4 silent errors instead of 12, but accepted 58.7% of rows instead of 66.3%, and could no longer read offline. The local recipe stays Nano + Nano.
- **Marker writing** is only in set B `ajuste`, so the `medir` numbers say nothing about it.
- **Set B photos are crops of whole-sheet photos,** not photos of single cut slips. R2 holds single slips, one of them bent.
- **The automatic tiebreak is off and not measured.** The third reading only orders the teacher's options. The model the design had planned for it, `gemini-3.8-flash`, gave no reading on the free tier on 16, 17 or 20 November.
- **Cloud failure handling was not measured.** What was seen in live runs:
  - boxes waited for a reading while a model answered with server errors ([R8](docs/startup-validations.md#r8-ios-build-instructions-from-a-clean-clone));
  - a timed-out call from the iPhone was retried and answered ([R5](docs/startup-validations.md#r5-app-check-enforced));
  - under a simulated outage, the demo's sample slips switched to the recorded reading, while an own photo stayed "Pending, retrying" and was never accepted with one reading ([Demo under a cloud outage](docs/startup-validations.md#demo-under-a-cloud-outage-plan-4-task-4)).

  The switch to another model of a fallback list, and review after the retries run out, were not seen live.
- **Notes written on the device are drafts.** In the demo-video take (12 notes by Apple's on-device model in an English class), some repeated a sentence many times, misstated a count, or named a mistake that is not on the ticket; the teacher reads each note before sharing it ([details](docs/startup-validations.md#on-device-notes-in-the-demo-video-take-plan-4-task-9)).
- **The iPhone app is not distributed:** without a paid Apple developer account there is no TestFlight or App Store build, and it runs only from a build on your own Mac. It uses App Check's debug provider in every build, and each install's token is registered by hand. Its times come from Debug builds.
- **Free-tier quotas,** read in the console on 2026-11-16 and 17 ([R4](docs/startup-validations.md#r4-free-quota)). Per project and per model: 500 requests per day for `gemini-3.5-flash-lite` and for `gemini-3.1-flash-lite`, and 15 per minute for `gemini-3.5-flash-lite`. All teachers and judges share them, and failed calls may count. On the free tier, every model tried failed or did not answer at some hour ([R10](docs/startup-validations.md#r10-cloud-recipe-accuracy)).
- **Nano needs Chrome on a desktop with the on-device model downloaded.** It was measured on one Windows PC. During the set B local run, Nano stopped answering after 20 to 25 minutes of continuous reading, several times.

## Firebase, service by service

| Service | Use |
|---|---|
| **AI Logic** | All of Tiza's AI. Web (`firebase` 13.3.0): Gemini Nano with `ONLY_ON_DEVICE`, Gemini models with `ONLY_IN_CLOUD`, and `PREFER_ON_DEVICE` only for the family message. iOS (`firebase-ios-sdk` 12.19.3): Foundation Models through a local-only session for the notes and a hybrid session for the family message, and Gemini in the cloud for reading. iOS stays on 12.19.x because 13.0.0 removed the sessions with Apple's model. |
| **App Check** | Web: reCAPTCHA Enterprise in production, and the debug provider in development. iOS: the debug provider, because App Attest needs a paid Apple account. Enforcement for AI Logic was shown on in the console on 2026-11-15. |
| **Auth** | Google sign-in on the web and on iOS. Anonymous sign-in for the demo. |
| **Firestore** | Each teacher's data under `users/{uid}`, isolated by the rules ([`firestore.rules`](firestore.rules)). The reading queue between devices: a device claims a slip with a lease, and readings are only appended. Work without a connection through the persistent cache. Box images as bytes, in documents separate from the metadata and under 1 MB each. |
| **Remote Config** | Live, project-wide switches with real-time updates: `cloud_images_enabled`, `arbiter_auto_accept`, `local_reading2_source`, the model fallback lists for each reading, the arbiter and text tasks, `retention_days` and `demo_daily_call_limit` ([`remoteconfig.template.json`](remoteconfig.template.json)). |
| **Hosting** | The web app, built from `web/dist`, as a PWA. |

No Cloud Functions, no Cloud Storage, no billing.

## The repository, running it and the tests

- `shared/`: the TypeScript core that both platforms follow: answer normalization, the consensus rules, routing, retries, the diagnosis, the slip layout and QR payload, the task registry, and the JSON vectors that the web and iOS must both pass.
- `web/`: the React web app. It holds the model calls through Firebase AI Logic, the slip rectification from photos, the reading engine, and the `/lab` pages that run the measurements.
- `ios/`: the iPhone app `Tiza` (how to build and run it: [`ios/README.md`](ios/README.md)), `TizaCore`, the Swift port of the shared core, and `TizaLab`, an iOS lab app for the startup checks.
- `eval/`: the evaluation sets and the JSON results of each run ([`eval/README.md`](eval/README.md)). Photo names and protocol values keep the Spanish identifiers they were recorded with; the README has a glossary.
- `docs/`: [`startup-validations.md`](docs/startup-validations.md), every measurement with its method, numbers and file.
- `scripts/`: Node scripts that copy the shared vectors to TizaCore, generate the set B protocol, check for leaked keys and deploy.

### Run the web app

```bash
npm ci
cp web/.env.example web/.env.local   # then fill it in with your Firebase project
npm run dev -w web
```

Vite prints the local address. The `/lab` pages exist only on this development server; the production build does not include them.

### Your own Firebase project

These steps were not run on a new project: Tiza was built on `tiza-e1a49`. They follow the repository's files.

1. Create a Firebase project and add a web app. Put its configuration in `web/.env.local` ([`web/.env.example`](web/.env.example) lists the keys).
2. Authentication: enable the Google and the Anonymous providers.
3. Firestore: create a database. Then deploy the rules, the field overrides and the Remote Config template: `npx firebase-tools deploy --only firestore,remoteconfig --project <your-project-id>`.
4. AI Logic: choose Get started and the Gemini Developer API.
5. App Check: register the web app with reCAPTCHA Enterprise and put the site key in `VITE_RECAPTCHA_SITE_KEY`. In development the app uses the debug provider: register the token that the browser console prints, or set `VITE_APPCHECK_DEBUG_TOKEN` to a token you registered.
6. Hosting, if you want it: `npm run build -w web`, then `npx firebase-tools deploy --only hosting --project <your-project-id>`. (`npm run deploy` is the author's checked deploy to `tiza-e1a49`.)

For the iPhone app, follow section 1 of [`ios/README.md`](ios/README.md).

### Tests

```bash
npm ci
npm test
(cd ios/TizaCore && swift test)   # on a Mac with Xcode 26.2
(cd ios/TizaCore && xcodebuild test -scheme TizaCore \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=26.2')
```

`npm test` runs the Vitest suites of `shared/` and `web/` and the Node tests of `scripts/`, the leak check included.

| Suite | Tests | Taken at |
|---|---|---|
| `shared/` | 893 | commit `f152b86` |
| `web/` | 1094 | commit `f152b86` |
| `scripts/` | 19 | commit `f152b86` |
| `ios/TizaCore` | 405 tests in 49 suites with `swift test` on macOS, and 404 on the iOS 26.2 simulator (the exit test runs only on macOS) | commit `b69d069` |

### Repeat the measurements

Run `npm run dev -w web` and open the `/lab` pages. Their cloud calls spend your project's quota. The models are not deterministic, so a new run gives somewhat different numbers.

- `/lab/set-a`: set A. Sheet 2 is private (`eval/private/`, outside git), so only sheet 1 can be run from the repository.
- `/lab/slip`: the batch mode. Choose 5 boxes and the photos of `eval/sets/R2/photos/` or `eval/sets/B/photos/`. It straightens and crops each photo. Then choose the expected set (R2 or B) and the `refined` crops, prepare the local model or set the cloud models, and run. "Download run JSON" saves the run. "Set B report" builds the report from the two run files without new calls: choose `eval/results/B-local-2026-11-23-pc.json` and `eval/results/B-cloud-2026-11-24-pc.json`.
- `/lab/print`: prints the set B slips ("Set B", at 100 % without fit to page).
- `/lab/set-c`: the synthetic set C. It needs the EMNIST files in `eval/private/C/` ([`eval/README.md`](eval/README.md)).
- `/lab`: a cloud connection probe, and the export of the demo's recorded reading.

## License

Apache-2.0. See [LICENSE](LICENSE).
