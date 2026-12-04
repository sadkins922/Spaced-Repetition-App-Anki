# Lexicon

Client-only English spaced repetition web app with FSRS-6 scheduling, background WASM parameter optimization, IndexedDB storage, and browser-local Anki (.apkg / .colpkg) import.

## Run Locally

```bash
npm install
npm run dev
```

## Build for Production

```bash
npm run build
```

## Publish to GitHub Pages

1. Create an empty repository on GitHub.
2. Add your remote and push the initial commit:

```bash
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

3. On GitHub, open Settings -> Pages, set Source to GitHub Actions, and wait for the Deploy to GitHub Pages workflow to finish.
