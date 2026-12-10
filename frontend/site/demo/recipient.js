// The recipient page from src/server.js + src/ui.js, running in the browser
// with a made-up folder for the landing page demo. Same stylesheet and same
// page script as the real one; only the network is faked: the passcode is
// checked here, the folder tree is static, and "downloads" just say what
// would have downloaded.
import { MODERN_STYLE, PUBLIC_RECIPIENT_JS, RECIPIENT_UI_STYLE, SHADCN_THEME_STYLE, UI_OVERRIDES } from '../../../src/ui.js';

const SHARE = { id: 'demo', name: 'Holiday Photos' };
const PASSCODE = 'SIGN-AL42-DEMO';
const TREE = [
  { name: 'Beach day', path: 'Beach day', type: 'directory', children: [
    { name: 'IMG_0042.heic', path: 'Beach day/IMG_0042.heic', type: 'file', size: 3100000 },
    { name: 'IMG_0043.heic', path: 'Beach day/IMG_0043.heic', type: 'file', size: 2870000 },
    { name: 'sunset.dng', path: 'Beach day/sunset.dng', type: 'file', size: 24800000 },
  ] },
  { name: 'family.mov', path: 'family.mov', type: 'file', size: 182000000 },
  { name: 'itinerary.pdf', path: 'itinerary.pdf', type: 'file', size: 860000 },
  { name: 'notes.txt', path: 'notes.txt', type: 'file', size: 2400 },
];
const sizes = new Map();
(function index(items) { for (const i of items) i.type === 'file' ? sizes.set(i.path, i.size) : index(i.children); })(TREE);
const bytes = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B';
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const style = document.createElement('style');
style.textContent = MODERN_STYLE + UI_OVERRIDES + SHADCN_THEME_STYLE + RECIPIENT_UI_STYLE + `
.demo-note{position:fixed;left:50%;bottom:16px;z-index:9;translate:-50% 0;max-width:calc(100% - 32px);padding:10px 16px;border-radius:999px;border:1px solid var(--border);background:#1d1913;color:var(--foreground);font-size:13px;box-shadow:0 12px 40px -12px #000;transition:opacity .2s}
.demo-note[hidden]{display:block;opacity:0;pointer-events:none}
.demo-hint{margin:14px 0 0;color:var(--muted);font-size:12px;text-align:center}
.demo-hint button{all:unset;cursor:pointer;color:var(--signal-glow);font-family:"JetBrains Mono",monospace;text-decoration:underline;text-underline-offset:3px}`;
document.head.append(style);

const root = document.querySelector('.recipient');
const note = Object.assign(document.createElement('div'), { className: 'demo-note', hidden: true });
document.body.append(note);
let noteTimer;
function say(text) {
  note.textContent = text; note.hidden = false;
  clearTimeout(noteTimer); noteTimer = setTimeout(() => { note.hidden = true; }, 3200);
}

// Every download link and zip request lands here instead of the network.
window.__demoDownload = href => {
  const url = new URL(href, location.href);
  const rest = url.pathname.split('/s/demo/')[1] || '';
  if (rest.startsWith('file/')) {
    const path = rest.slice(5).split('/').map(decodeURIComponent).join('/');
    return say(`Demo: the real link would now download ${path.split('/').pop()} (${bytes(sizes.get(path) || 0)}).`);
  }
  const paths = url.searchParams.get('paths');
  const picked = paths ? JSON.parse(paths) : null;
  const files = [...sizes.keys()].filter(p => !picked || picked.some(q => p === q || p.startsWith(q + '/')));
  const total = files.reduce((sum, p) => sum + sizes.get(p), 0);
  say(`Demo: the real link would now stream ${files.length} file${files.length === 1 ? '' : 's'} (${bytes(total)}) as one zip.`);
};
document.addEventListener('click', event => {
  const link = event.target.closest?.('a[href^="/s/demo/"]');
  if (link) { event.preventDefault(); window.__demoDownload(link.getAttribute('href')); }
}, true);

function gate(error = '') {
  root.innerHTML = `<section class="recipient-card"><div class="recipient-icon">FS</div><p class="eyebrow">SIGNAL &middot; SECURE TRANSFER</p><h1>${escapeHtml(SHARE.name)}</h1><p class="recipient-copy">This folder is protected. Enter the passcode the sender shared with you to view and download files.</p><form><label class="field"><span>Passcode</span><input name="passcode" type="text" autocomplete="off" placeholder="XXXX-XXXX-XXXX" required></label>${error ? `<p class="recipient-error">${escapeHtml(error)}</p>` : ''}<button class="button primary recipient-submit">Open secure folder</button></form><p class="demo-hint">Demo passcode: <button type="button">${PASSCODE}</button></p></section>`;
  const input = root.querySelector('input');
  root.querySelector('.demo-hint button').onclick = () => { input.value = PASSCODE; input.focus(); };
  root.querySelector('form').onsubmit = event => {
    event.preventDefault();
    input.value.trim().toUpperCase() === PASSCODE ? open() : gate('Incorrect passcode. Please try again.');
  };
}

function open() {
  window.SHARE = SHARE;
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => String(input).endsWith('/s/demo/tree')
    ? Promise.resolve(new Response(JSON.stringify(TREE), { headers: { 'content-type': 'application/json' } }))
    : realFetch(input, init);
  const script = document.createElement('script');
  script.type = 'module';
  // The page script navigates to download; route those to the demo instead.
  script.textContent = PUBLIC_RECIPIENT_JS.replace(/window\.location\.href = ([^;]+);/g, 'window.__demoDownload($1);');
  document.body.append(script);
}

gate();
