// Copies the built frontend (dashboard + recipient page) into the Android
// app's assets, so the Kotlin server serves exactly what src/server.js does.
// Run from the repo root after `npm run build` (Gradle's preBuild runs it).
import fs from 'node:fs';

const out = 'android/app/src/main/assets/web';
for (const page of ['index.html', 'recipient.html']) {
  if (!fs.existsSync(`frontend/dist/${page}`)) throw new Error(`frontend/dist/${page} is missing - run "npm run build" first`);
}
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync('frontend/dist', out, { recursive: true });
console.log(`Android web assets written to ${out}`);
