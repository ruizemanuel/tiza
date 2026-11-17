# R2 and R12 on iOS (task 11, step 6)

How `eval/results/R2-ios-2026-11-17.json` and `eval/results/R12-ios-2026-11-17.json` were made from the 24 photos in `../photos/`.

## On the iPhone

TizaLab (`ios/TizaLab`, built at `c1a1bc9`) on the iPhone 16, iOS 26.6.1. The photos were copied unchanged to the app's `Documents/inbox/` and run with:

```bash
xcrun devicectl device process launch --device <device> app.tiza.lab -- \
  -tizalab-run reset -tizalab-e6 <the 24 file names, comma-separated> -tizalab-boxes 5
```

That runs E6 on each photo (Vision QR on the file's pixels without its EXIF orientation, `matchSlip` from TizaCore, five crops at 10 px/mm), then E7 (Vision OCR) on each crop. The app exported its JSON, and the five crops of each photo were copied back from `Documents/e6/<photo>/`. Both files keep each E6 and E7 row as the app exported it, under `device`. No model was called.

## On the Mac

Build `swiftc -O -o visionqr visionqr.swift`, and bundle the TypeScript script from the repository root with `npx rolldown eval/sets/R2/analysis-ios/r2ios.ts --file r2ios.mjs --format esm --platform node`. Then:

```bash
visionqr qr visionqr.json rgba/ eval/sets/R2/photos/*.jpg
visionqr rgba rgba/ <the crops copied from the iPhone>/*/box-*.png
node r2ios.mjs <TizaLab export.json> visionqr.json rgba/ eval/sets/R2/expected.json \
  eval/results/R2-ios-2026-11-17.json eval/results/R12-ios-2026-11-17.json
```

- `visionqr.swift` makes the same Vision call as E6 on the Mac and writes the decoded pixels of the photos and the crops.
- `r2ios.ts`, for R2, fits those QR corners with `matchSlip` from `@tiza/shared` and checks that the fit gives the residual, scale and seat that E6 reported on the iPhone (`sameFitAsDevice`). With that homography it measures the printed box edges against `LAYOUT_T1` with `measureBoxEdges`, the detector of the web batch (`web/src/imaging/boxEdges.ts`). It also runs `cropBorderIntrusion` on the iPhone's own crops.
- For R12, `r2ios.ts` normalizes each E7 reading and each expected value with `normalizeAnswer` and compares them the way `summarizeRun` does, without accepting equivalent fractions.

On `motog32-buena-4.jpg`, Vision on the Mac found other QR corners than on the iPhone (residual 5.086 px against 3.206 px). Its edge numbers therefore come from the Mac's fit, and the edge counts in `summary` leave it out. Its crops are the iPhone's, so it counts for intrusion.
