# css/ folder

- `default.css`  → default style (Dark Classic).
- `editorial.css` → "Paper Route" style (light/dark forest-green).
- `themes.js`    → **style manifest**: every .css file in this folder is a style; add one line to `themes.js` to make it appear in the selector (🎨 icon in the header).

## How to create a new style

1. Copy e.g. `default.css` to `mystyle.css` and tweak it.
2. In `themes.js`, add:
   ```js
   { id: 'mystyle', name: 'My Style', file: 'mystyle.css' },
   ```
3. Done! It will automatically appear in the app's 🎨 dropdown.

Styles must define the same set of classes (copy a whole existing CSS as a base) and optionally a light/dark theme via `[data-theme="light"]` / `[data-theme="dark"]`.
