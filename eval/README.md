# Evaluation sets

Handwritten answer boxes with their expected answers, used by the lab pages to measure the reading recipes.

## Set A

24 answer boxes per sheet, cropped one by one from two photographed worksheets (they come from the spike that preceded this repository). Both sheets have the same 24 expected answers.

- `sets/A/expected.json`: `{ note, boxes: [{ id, expected, type, inScope }] }`. `type` is the answer type the app knows because it generates the worksheet; it is never the answer. `inScope` is `false` for B11, B19 and B24 (types `expression` and `measure`), which the reader does not handle: the lab leaves them out, so each sheet has 21 boxes in scope.
- `sets/A/crops/sheet1_B01.png` to `sheet1_B24.png`: sheet 1, written by Emanuel. Public, in git.
- `private/A/crops/`: sheet 2, written by another person. It is never published: `eval/private/` is ignored by git, and it never goes into `web/dist`. Only the development server serves it, under `/__private/` (see `web/vite.config.ts`).

`/lab/set-a` reads these files. It splits the boxes in scope of each sheet, in id order, into `ceil(n / 5)` virtual slips as even as possible, larger ones first (21 boxes: 5-4-4-4-4), and runs a reading recipe on them.

The `ms` of a view reading is the time of the whole call, shared by every box of that slip. So `perReader.avgMs` cannot be compared between a per-box reader (one call per box) and a view reader (one call per slip).

## Set E6

Two photos of one printed T1 slip (ticket `TEST0001`, seat 1, five boxes answered in pencil by Emanuel), taken with an iPhone 16 for the E6 check of task 10 (`docs/validaciones-arranque.md`, "Vision (task 10)"). Public, in git.

- `sets/E6/iphone16-up.jpg`: the slip upright, 4032x3024.
- `sets/E6/iphone16-down.jpg`: the same slip upside down, 4032x3024.
- `sets/E6/analysis/`: the Mac scripts and their output for the geometry and orientation checks in that section of the doc (see its README).

The metadata was stripped with ImageIO (`CGImageDestinationCopyImageSource` with `kCGImageMetadataShouldExcludeGPS`) without re-encoding: the decoded pixels are identical to those of the camera files. The files have no EXIF block: the GPS and the rest of the EXIF were removed. What remains is JFIF, an empty XMP packet, MPF, the ICC profile and Apple's AROT segment. With no orientation tag, the photos read as upright (orientation 1).
