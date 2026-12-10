// Copies the built dashboard and the recipient page's CSS/JS into the Android
// app's assets, so the Kotlin server serves exactly what src/server.js does.
// Run from the repo root after `npm run build` (Gradle's preBuild runs it).
import fs from 'node:fs';
import path from 'node:path';
import { MODERN_STYLE, PUBLIC_RECIPIENT_JS, RECIPIENT_UI_STYLE, SHADCN_THEME_STYLE, UI_OVERRIDES } from '../src/ui.js';

const out = 'android/app/src/main/assets/web';
if (!fs.existsSync('frontend/dist/index.html')) throw new Error('frontend/dist is missing - run "npm run build" first');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync('frontend/dist', out, { recursive: true });
fs.writeFileSync(path.join(out, 'style.css'), MODERN_STYLE + UI_OVERRIDES + SHADCN_THEME_STYLE + RECIPIENT_UI_STYLE);
fs.writeFileSync(path.join(out, 'public-recipient.js'), PUBLIC_RECIPIENT_JS);
console.log(`Android web assets written to ${out}`);
