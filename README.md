# Tiza

Paper exit tickets read by AI. A value is accepted only when two independent readings agree after normalization.

## Layout

- `shared/`: pure TypeScript core (answer normalization) and the JSON vectors that every platform must pass.
- `web/`: React web app: the model calls through Firebase AI Logic, slip rectification from photos, and the internal `/lab` pages.
- `ios/`: the iPhone app `Tiza` (how to build and run it: [`ios/README.md`](ios/README.md)), `TizaCore`, the Swift port of the shared core, and `TizaLab`, an iOS lab app for the startup checks.
- `eval/`: evaluation sets of handwritten answer boxes and the JSON results of each run (see `eval/README.md`).
- `scripts/`: Node scripts that copy the shared vectors to `TizaCore` and generate the set B protocol.

## Tests

```bash
npm install
npm test
```

## License

Apache-2.0. See [LICENSE](LICENSE).
