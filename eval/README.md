# Evaluation sets

Handwritten answer boxes with their expected answers, used by the lab pages to measure the reading recipes.

## Set A

24 answer boxes per sheet, cropped one by one from two photographed worksheets (they come from the spike that preceded this repository). Both sheets have the same 24 expected answers.

- `sets/A/expected.json`: `{ note, boxes: [{ id, expected, type, inScope }] }`. `type` is the answer type the app knows because it generates the worksheet; it is never the answer. `inScope` is `false` for B11, B19 and B24 (types `expression` and `measure`), which the reader does not handle: the lab leaves them out, so each sheet has 21 boxes in scope.
- `sets/A/crops/sheet1_B01.png` to `sheet1_B24.png`: sheet 1, written by Emanuel. Public, in git.
- `private/A/crops/`: sheet 2, written by another person. It is never published: `eval/private/` is ignored by git, and it never goes into `web/dist`. Only the development server serves it, under `/__private/` (see `web/vite.config.ts`).

`/lab/set-a` reads these files. It splits the boxes in scope of each sheet, in id order, into `ceil(n / 5)` virtual slips as even as possible, larger ones first (21 boxes: 5-4-4-4-4), and runs a reading recipe on them.

The `ms` of a view reading is the time of the whole call, shared by every box of that slip. So `perReader.avgMs` cannot be compared between a per-box reader (one call per box) and a view reader (one call per slip).
