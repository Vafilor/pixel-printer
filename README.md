# Pixel Printer

Pixel Printer is a simple browser editor for making pixel art you can 3D print. Draw one layer at a time, preview your design from any angle, and export it as a flat-backed 3D model.

## Run locally

Use Node.js 22 or newer and Python 3.11 or newer.

```sh
npm ci
npm run dev
```

[Open the local editor](http://127.0.0.1:4173/) to try the sample design, or choose **New** to start from scratch.

Choose **Save JSON** to download an editable project. Use **Import** to reopen it.

## Export for printing

- **STL** for single-color printing.
- **3MF** for multicolor printing in Bambu Studio. Use a saved Bambu Studio project with at least one filament profile as a template. Keep the original Pixel Printer export so you can reopen and edit your artwork.

## Python CLI

Use `uv` to export artwork JSON from the command line. [Artwork file format](FORMAT.md)

```sh
uv run pixel-printer export examples/tile.json -o tile.stl
```

## Run tests

```sh
npm test
uv run python -m unittest discover -s tests
```

## License

Pixel Printer is licensed under [PolyForm Perimeter 1.0.0](LICENSE).

## Publish on GitHub Pages

After testing locally, push the project to GitHub. In **Settings → Pages**, choose **GitHub Actions** as the source, then run **Deploy Pixel Printer to Pages** from the **Actions** tab.
