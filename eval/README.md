# Evaluation sets

Handwritten answer boxes with their expected answers, used by the lab pages to measure the reading recipes.

## Glossary of data identifiers

The photo names, the protocol values, the JSON files of the evaluation sets and their results, and the evidence file names keep the Spanish identifiers they were recorded with. They are evidence: they are not renamed or rewritten, and the code that reads them uses the same values.

- `buena` / `mala`: in a photo name (`<phone>-buena|mala-<seat>.jpg`), good light and poor light.
- `split`, which part of the protocol a seat belongs to:
  - `medir`: the measured part, about two thirds (27 of the 40 seats). The published numbers come from it.
  - `ajuste`: the tuning part (seats divisible by 3), where prompts may be tuned.
- `instrument`, what the slip was filled in with: `lapiz` is pencil, `lapicera` is pen and `marcador` is marker.
- `style`, how it was written: `imprenta` is print, `cursiva` is cursive, `apurada` is hurried and `mano_no_dominante` is the non-dominant hand.
- `note: "no_letter"`: a `choice` box that holds something other than a letter A to D.

## Set A

24 answer boxes per sheet, cropped one by one from two photographed worksheets (they come from the spike that preceded this repository). Both sheets have the same 24 expected answers.

- `sets/A/expected.json`: `{ note, boxes: [{ id, expected, type, inScope }] }`. `type` is the answer type the app knows because it generates the worksheet; it is never the answer. `inScope` is `false` for B11, B19 and B24 (types `expression` and `measure`), which the reader does not handle: the lab leaves them out, so each sheet has 21 boxes in scope.
- `sets/A/crops/sheet1_B01.png` to `sheet1_B24.png`: sheet 1, written by Emanuel. Public, in git.
- `private/A/crops/`: sheet 2, written by another person. It is never published: `eval/private/` is ignored by git, and it never goes into `web/dist`. Only the development server serves it, under `/__private/` (see `web/vite.config.ts`).

`/lab/set-a` reads these files. It splits the boxes in scope of each sheet, in id order, into `ceil(n / 5)` virtual slips as even as possible, larger ones first (21 boxes: 5-4-4-4-4), and runs a reading recipe on them.

The `ms` of a view reading is the time of the whole call, shared by every box of that slip. So `perReader.avgMs` cannot be compared between a per-box reader (one call per box) and a view reader (one call per slip).

## Set E6

Two photos of one printed T1 slip (ticket `TEST0001`, seat 1, five boxes answered in pencil by Emanuel), taken with an iPhone 16 for the E6 check of task 10 (`docs/startup-validations.md`, "Vision (task 10)"). Public, in git.

- `sets/E6/iphone16-up.jpg`: the slip upright, 4032x3024.
- `sets/E6/iphone16-down.jpg`: the same slip upside down, 4032x3024.
- `sets/E6/analysis/`: the Mac scripts and their output for the geometry and orientation checks in that section of the doc (see its README).

The metadata was stripped with ImageIO (`CGImageDestinationCopyImageSource` with `kCGImageMetadataShouldExcludeGPS`) without re-encoding: the decoded pixels are identical to those of the camera files. The files have no EXIF block: the GPS and the rest of the EXIF were removed. What remains is JFIF, an empty XMP packet, MPF, the ICC profile and Apple's AROT segment. With no orientation tag, the photos read as upright (orientation 1).

## Set R2

The 24 photos of task 11 (R2 and R12 in `docs/startup-validations.md`): six printed T1 slips (ticket `TEST0001`, seats 1 to 6, five boxes each), printed without names and filled in by Emanuel, seats 1 to 3 in pencil and 4 to 6 in pen. Each slip was photographed four ways. Slip 1 is the same physical slip as set E6, which holds two more photos of it. Slip 1 was printed at a print shop, and the source file of that print was not recorded; whether slips 2 to 6 come from the same print was not recorded either (`docs/startup-validations.md`: "The photos" under R2, and "QR corner order" under "Vision (task 10)"). Public, in git.

- `sets/R2/expected.json`: `{ note, ticketId, boxes: [{ id, seat, n, expected, type }] }`, with `id` = `N<seat>-C<n>`. Every type in it is one the reader handles.
- `sets/R2/photos/<phone>-<light>-<seat>.jpg`: `phone` is `iphone16` or `motog32`, `light` is `buena` (good) or `mala` (poor), and `seat` goes from 1 to 6. Each file holds one slip; 18 of the 24 are crops Emanuel made from 6 wider shots with three slips each (all the Moto G32 files and the iPhone poor-light ones). The poor-light photos carry EXIF orientation 3: decoded with it applied, as the web lab does, the slip is upside down; the stored pixels have it upright. `iphone16-buena-6` was taken again, because the first crop cut box 1's left border.
- Metadata: before the photos went into git, they were stripped without re-encoding. Only the primary JPEG was kept (the second image of the iPhone's MPO files was dropped), with its ICC profile. Every other metadata segment was removed (EXIF with the GPS, XMP, MPF, comments), and a minimal EXIF holding only the orientation was written back where it is not 1.
- `sets/R2/analysis-ios/`: the Mac scripts that turned the iPhone's export into the iOS evidence (see its README). The crops TizaLab saved on the iPhone are not in git, so the iOS crop-intrusion count cannot be recomputed from the repository.

The batch mode of `/lab/slip` reads these photos: it rectifies each one, measures where the printed box edges land (with the two-QR fit and with the refined fit) and can run a reading recipe on the crops. Its outputs are `eval/results/R2-web-*.json`; `R2-E6-web-lote-*.json` is the same batch on the two photos of set E6.

## Set B

The protocol of set B, the larger handwriting set that plan 4 photographs and measures.

- `sets/B/protocol.json`: 40 slips of 5 boxes (200 boxes), ticket `SETB0001`. It is generated by `scripts/make-set-b.mjs` with seed 20261116; do not edit it by hand. Each slip header says the instrument and the writing style, and each box line says what to write. `split` is `ajuste` for seats divisible by 3 (prompts may be tuned on them) and `medir` for the rest (the part that is measured). 6 of the 20 `choice` boxes hold something that is not a letter from A to D (`note: "no_letter"`, 4 of them in `medir`): any value accepted automatically there, blank included, is a silent error. 8 boxes are left blank (5 in `medir`).
- To print it: `/lab/print` → "Set B", at 100 % without fit to page. The photos show the slip headers and box lines in Spanish, as they were printed (`Conjunto B`, `Instrumento: lápiz · Estilo: imprenta`); the lab now prints them in English, but the boxes, the QR codes and the geometry did not change, and the readers see only the boxes.
- `sets/B/photos/<phone>-<light>-<seat>.jpg`: `phone` is `iphone16` or `motog32`, `light` is `buena` (good) or `mala` (poor), and `seat` goes from 1 to 40 (160 files). Each of the 14 printed sheets was photographed whole with each phone, once in good light and once in poor light (56 sheet photos), so every slip has the same four photos. The files are crops of those sheet photos, not photos of cut slips: see "Crops of whole-sheet photos". The set was filled in as printed (the instrument follows the sheet row, so every marker slip is a seat divisible by 3, which `split` puts in `ajuste`).
- `sets/B/crops.json`: for each crop, the sheet photo it comes from and the numbers of the crop (see "Crops of whole-sheet photos").
- Results (plan 4, measured with `/lab/slip` on the PC's Chrome, the `refined` crops; see `docs/startup-validations.md`, "Set B (plan 4)"):
  - `results/B-local-2026-11-23-pc.json`: the local run, Gemini Nano per box + Nano on the boxes view, no arbiter. All 160 photos, 800 rows, 960 calls, 2 failed. Each row keeps its raw readings; the record also keeps each photo's crop flags.
  - `results/B-cloud-2026-11-24-pc.json`: the cloud run, `gemini-3.1-flash-lite` on the boxes view + `gemini-3.5-flash-lite` on the reversed view, a 13 s pause. 160 photos, 320 calls, 29 failed (26 of them `gemini-3.1-flash-lite`, mostly in the last 21 slips).
  - `results/B-report-2026-11-24.json` and `.md`: the report built from both runs with the product's box rules as of 2026-11-24, including the improper-fraction rule: the three recipes (local Nano + Nano, local with reading 2 in the cloud, cloud) by row and by written box, split into `medir` and `ajuste`, the `choice` boxes without a letter, the breakdowns, and the refinement on the web and on iOS.
  - `results/B-report-2026-11-24-before-improper-fraction.json`: the same report as first built, before that rule was added. It is kept as the record of the numbers the rule was decided on (see "Design change" in `docs/startup-validations.md`, "Set B (plan 4)"). Only the JSON is kept: the code that writes the Markdown no longer has the old rule text, so that report's Markdown cannot be regenerated.

## Set C

An optional synthetic set with many writers: 40 printed T1 slips (ticket `SETC0001`, seats 1 to 40, five `integer` boxes each) whose photos `/lab/set-c` generates in memory from EMNIST handwritten digits. No photo is stored anywhere; only the code is in git.

- Data: the digits test split of EMNIST (40,000 digits of 28 x 28 pixels and their labels), in two files that are not in the repository: `private/C/emnist-digits-test-images-idx3-ubyte.gz` and `private/C/emnist-digits-test-labels-idx1-ubyte.gz`. They are the two `emnist-digits-test-*` files inside https://biometrics.nist.gov/cs_links/EMNIST/gzip.zip. They are used only locally, to synthesise test photos: `eval/private/` is ignored by git and never goes into `web/dist`, and only the development server serves it, under `/__private/`.
- Licence (pages read on 2026-11-23): the EMNIST page (https://www.nist.gov/itl/products-and-services/emnist-dataset) and its Readme carry no licence text, only a request to cite Cohen, G., Afshar, S., Tapson, J., & van Schaik, A. (2017). EMNIST: an extension of MNIST to handwritten letters. arXiv:1702.05373. EMNIST is derived from NIST Special Database 19 (https://www.nist.gov/srd/nist-special-database-19, DOI 10.18434/T4H01C), whose page carries no licence either. NIST's copyright page (https://www.nist.gov/copyrights-disclaimers) treats information on NIST sites as public information, except material marked as copyrighted. NIST's licensing statement (https://www.nist.gov/open/license) puts NIST data under 17 U.S.C. §105 and asks that NIST be acknowledged as the source, except Standard Reference Data (SRD), which carry a copyright of the U.S. Secretary of Commerce with a required notice ("NIST Standard Reference Data (SRD); ©Copyright [YEAR] by the U.S. Secretary of Commerce on behalf of the United States of America. All rights reserved."). None of these pages says which of the two SD19 falls under: its page sits under nist.gov/srd/, but it is not on the list of free SRD. Source of the digits: NIST (EMNIST, derived from NIST SD19).
- Slips (`planSetC` in `web/src/lab/setC.ts`, from a seed): 20 of the 200 boxes are blank, and the other 180 hold a number of 1, 2 or 3 digits (60 of each, no leading zero). Each digit is a different EMNIST sample with that label, so the expected answer is the number its samples' labels spell.
- Photos (`web/src/lab/setCPhoto.ts`): the slip SVG used for printing (real QR codes and printed box borders) on paper on a table, at 12 px/mm; each digit in dark ink inside its box, upright (EMNIST stores its images transposed), with a little scale, rotation and offset, at least 3 mm from the printed border; then a perspective of up to 2 degrees, blur, noise, a light gradient and JPEG at quality 85. The photos go through the same batch as set B (QR, rectification, refinement) and are read with the same recipes. The run JSON files and the report (`setCReport`) hold no images.
- What it is: isolated digits by the writers of NIST SD19, composed onto the slip by code. It is not children's handwriting, and it has no fractions, decimals or words.
- Results (plan 4, seed 20261123, measured with `/lab/set-c` on the PC, the `refined` crops; see [`docs/startup-validations.md`, "Set C (plan 4)"](../docs/startup-validations.md#set-c-plan-4)):
  - `results/C-local-2026-11-23-pc.json`: the local run, Gemini Nano per box + Nano on the boxes view, no arbiter. 40 slips, 200 rows, 240 calls, 1 failed.
  - `results/C-cloud-2026-11-24-pc.json`: the cloud run, `gemini-3.1-flash-lite` on the boxes view + `gemini-3.5-flash-lite` on the reversed view, a 13 s pause. 40 slips, 200 rows, 80 calls, 1 failed.
  - `results/C-report-2026-11-24.json` and `.md`: the report built from both runs with `setCReport` and `setCMarkdown` (`web/src/lab/setCReport.ts`): the three recipes (local Nano + Nano, local with reading 2 in the cloud, cloud) over the whole set, the silent errors, and the breakdowns by digits of the box and by crop fit.
  - Rows auto-accepted, and silent errors: cloud 190 of 200 (95.0%), 0; local Nano + Nano 164 (82.0%), 1 (setc-22 N22-C1, "302" accepted as "301"); local with reading 2 in the cloud 173 (86.5%), 0.

## Set D

The demo class of the product's demo mode (task 9a and task 16): ticket `DEM00001`, 12 slips filled in by Emanuel.

- `sets/D/protocol.json`: the class (14 students; seats 13 and 14 hand in no slip), and for each of the 12 slips the instrument, the five boxes with their type and expected answer (an empty `expected` is a blank box) and `expectedGroup`, the group diagnose gives the slip when every box is read as expected. Written by hand for the demo: do not edit it without reprinting and refilling the slips.
- `sets/D/photos/<phone>-<seat>.jpg`: `phone` is `iphone16` or `motog32`, and `seat` goes from 1 to 12 (24 files). Each of the 4 printed sheets was photographed whole with each phone, in good light. The files are crops of those sheet photos: see "Crops of whole-sheet photos".
- `sets/D/crops.json`: the same as for set B.
- The demo's sample photos (`web/public/demo/photos/`) are 12 of these crops, one per seat: the iPhone 16 crop of each seat except 4 and 7, whose iPhone crops do not refine. For those two seats the demo uses the Moto G32 crops. They were reduced so that a demo run downloads little: long side 2000 px, JPEG quality 85, no EXIF, 131 to 201 KB each. The exception is `iphone16-10`, which did not refine at 2000 px (8.9 px/mm) and is 2400 px, 267 KB (10.7 px/mm). All 12 are 2.3 MB in total. In the batch mode of `/lab/slip` all 12 are rectified, with the seat their name says, and refined (2026-11-21).
- `web/public/demo/recorded.json` is the demo's recorded reading (spec §9), exported from `/lab` on 2026-11-21. It holds the two cloud readings of each box of those 12 photos: `gemini-3.1-flash-lite` on the boxes view and `gemini-3.5-flash-lite` on the reversed view. Read through the product (the demo account on localhost, "Use sample photos", read in the cloud), 58 boxes were accepted and 2 were blank, none went to review, and all 60 equal `protocol.json`. The two readers gave the same answer on every box. The app uses it only in the demo and only for the sample photos, labelled "Recorded reading". It does so when the visitor's daily limit or the project's shared cloud quota runs out, when one of a sample slip's cloud readings fails twice (the last time with a model error) or runs out of retries, and while the demo cannot count its cloud calls.

## Crops of whole-sheet photos (sets B and D)

On 2026-11-21 Emanuel photographed each printed A4 sheet whole and uncut (three slips per sheet). The slips were cropped out of those photos by a script on the PC. The sheet photos are not in git.

- Sheet photos: iPhone 16 at 24 MP (5712 x 4284, MPO files: a JPEG with embedded images, with GPS in the EXIF) and Moto G32 at 12 MP (4080 x 3072, JPEG, no GPS). The EXIF orientation is applied first.
- The two QR codes of each slip are found with zxing-wasm 3.1.7, the app's reader, with the app's options, on a half-size copy of the photo. Every one of the 64 photos gave all its QR codes. Their eight corners (each symbol's own top-left, top-right, bottom-right, bottom-left) and their places on the slip (`LAYOUT_T1`, in millimetres) give a homography from the slip to the full-size photo. Its largest reprojection error over the eight corners is 9.4 px (about 0.5 mm).
- Crop: the axis-aligned rectangle that holds the slip's cut lines (210 x 99 mm) plus 2 mm, taken from the full-size photo, so the slip keeps the photo's own perspective and light. Had another slip's QR code fallen inside that rectangle, the part outside the slip would have been painted the colour of the paper; none did, so no pixel was painted. In two crops (`motog32-buena-3` and `motog32-buena-6` of set B) part of the 2 mm margin fell outside the photo. Each crop is then turned by a multiple of 90 degrees so that the slip is upright.
- One JPEG re-encode at quality 92, with the camera's ICC profile where there was one (iPhone) and no EXIF block: no GPS, no orientation tag, no camera data.
- Scale: 11.2 to 17.9 photo pixels per millimetre of the slip (the iPhone about 17 to 18, the Moto about 12 to 13).
- Checks:
  - every crop holds exactly two QR codes, both of the seat its name says, with A above and left of B (zxing-wasm in Node, 184 of 184);
  - the batch mode of `/lab/slip`, 5 boxes: 184 of 184 rectified, with the seat its name says. 173 of 184 refined: Moto G32 132 of 132, iPhone 16 41 of 52. The 11 that do not refine are all iPhone crops: `iphone16-4` and `iphone16-7` of set D, and `iphone16-buena-1`, `iphone16-buena-37`, `iphone16-mala-3`, `-8`, `-9`, `-15`, `-16`, `-25` and `-28` of set B. Their 55 boxes go to review (`cropFlags`). No refined slip sent a box to review. The batch file is `results/DB-crops-web-lote-2026-11-21.json`.
- `crops.json` of each set: for each crop, `sheetPhoto` (the camera file name of the sheet photo), `seat`, `pxPerMm` (along the slip's midline), `angleDeg` (the slip's x axis in the photo after the EXIF orientation, before the 90-degree turn), `rot90` (quarter turns applied), `residualPx` (the largest reprojection error of the eight QR corners), `clipped` (part of the 2 mm margin fell outside the photo), `width` and `height`.
- What these crops do not show: a slip cut by hand and photographed on its own, with its cut edge on a table and the curl a cut slip can take. Set R2 holds single slips, one of them bent.
