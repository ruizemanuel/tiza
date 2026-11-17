# E6 analysis (task 10)

Mac scripts behind the geometry and orientation notes under "Vision (task 10)" in `docs/validaciones-arranque.md`. They read the photos and do not change the app. The `.txt` files are their output as run on 2026-11-17, on macOS with Vision.

The scripts were first written in a scratch folder on 2026-11-16. That folder was cleared overnight, so they were recreated as written then and run again. The numbers match the ones reported on 2026-11-16.

Build each one with `swiftc -O -o <name> <name>.swift`.

| Script | Run as | Output | What it shows |
|---|---|---|---|
| `fitcheck.swift` | `fitcheck ../iphone16-up.jpg`, then `../iphone16-down.jpg` | `fitcheck.txt` | The slip homography fitted like TizaCore from Vision's QR corners: max residual 4.936 and 10.204 px, the same as on the iPhone. Then from corners moved to the dark edge of each symbol. For each fit, the printed box borders found along the box row, in slip mm. Read the `border centers` line; the `measured - layout` line pairs each layout border with the nearest center, which can be the neighbouring border. |
| `boxanchor.swift` | `boxanchor ../iphone16-up.jpg 4.15,37.00,39.02,71.75,73.78,106.40,108.45,141.10,143.15,175.78` and `boxanchor ../iphone16-down.jpg 2.75,36.58,38.65,71.83,73.90,106.75,108.85,141.48,143.50,175.90`: the left and right borders of each box in the QR-fit frame, from `fitcheck.txt` (box 1's left border is the darkest point between 2 and 12 mm) | `boxanchor.txt` | The homography fitted to the 20 corners of the five printed boxes instead, and where Vision's QR corners land in that frame. |
| `qrmeasure.swift` | `qrmeasure ../iphone16-up.jpg 872 40 1165` | `qrmeasure-up.txt` | For each QR, Vision's corners against the dark edge of the symbol, in px, and the box borders along a band through the boxes, in photo px. The last three numbers locate the band on a 1400 px wide preview. |
| `lines.swift` | `lines photo-up/box-1.png ...` | `lines-crops.txt` | Dark columns and rows in the ten crops that E6 saved on the iPhone (`Documents/e6/photo-up/` and `photo-down/`). The crops are not in the repository. |
| `orient.swift` | `orient <Moto G32 photo> <preview prefix>` | `orient-moto-g32.txt` | Vision OCR of a Moto G32 photo of the slip with `.up` and with its EXIF orientation (3). The photo is not in the repository. |
| `stripgps.swift` | `stripgps <camera file> <output>` | none | How `iphone16-up.jpg` and `iphone16-down.jpg` were made from the camera files, without re-encoding. |
| `samepix.swift` | `samepix <camera file> <output>` | `samepix.txt` | That the decoded pixels of each output equal those of its camera file. |
