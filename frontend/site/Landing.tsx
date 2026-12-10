import { useEffect, useState } from "react";
import {
  Activity,
  ArrowDown,
  Github,
  HardDrive,
  Heart,
  KeyRound,
  Package,
  Sparkles,
  Code2,
} from "lucide-react";
import { BeaconMark } from "@/components/BeaconMark";
import { GlassButton, GlassCard } from "@/components/liquid-glass";
import { PLATFORM_ICONS, type PlatformIcon } from "./platform-icons";

const REPO = "HindzSight/Signal";
const RELEASES = `https://github.com/${REPO}/releases/latest`;

type Asset = { name: string; size: number; browser_download_url: string };
type Platform = "mac" | "windows" | "linux" | "android";
type Release = { version: string; assets: Asset[] } | "error" | null;

// Android first: its user agent also says "Linux".
function detectPlatform(): Platform | null {
  const ua = navigator.userAgent;
  const platform = navigator.platform || "";
  if (/Android/i.test(ua)) return "android";
  if (/Mac/i.test(platform) || /Mac/i.test(ua)) return "mac";
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return "windows";
  if (/Linux/i.test(platform) || /Linux/i.test(ua)) return "linux";
  return null;
}

function fmtSize(bytes: number) {
  const mb = bytes / 1_000_000;
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

type Download = { label: string; asset?: Asset };
type PlatformCard = { key: Platform; icon: PlatformIcon; name: string; sub: string; downloads: Download[] };

function platformCards(assets: Asset[]): PlatformCard[] {
  const find = (re: RegExp) => assets.find((a) => re.test(a.name));
  return [
    {
      key: "mac", icon: "mac", name: "macOS", sub: "Apple Silicon or Intel",
      downloads: [
        { label: "Apple Silicon", asset: find(/arm64\.dmg$/i) },
        { label: "Intel", asset: find(/(?<!arm64)\.dmg$/i) },
      ],
    },
    { key: "windows", icon: "win", name: "Windows", sub: "x64 installer", downloads: [{ label: "Installer (.exe)", asset: find(/\.exe$/i) }] },
    { key: "linux", icon: "linux", name: "Linux", sub: "AppImage, no install needed", downloads: [{ label: "AppImage", asset: find(/\.AppImage$/i) }] },
    { key: "android", icon: "android", name: "Android", sub: "Android 11+, 64-bit ARM phones", downloads: [{ label: "APK", asset: find(/\.apk$/i) }] },
  ];
}

function useLatestRelease(): Release {
  const [release, setRelease] = useState<Release>(null);
  useEffect(() => {
    fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((r) => setRelease({ version: r.tag_name || r.name || "latest", assets: r.assets || [] }))
      .catch(() => setRelease("error"));
  }, []);
  return release;
}

function Logo({ icon, className }: { icon: PlatformIcon; className?: string }) {
  const { viewBox, paths } = PLATFORM_ICONS[icon];
  return (
    <svg viewBox={viewBox} fill="currentColor" aria-hidden className={className}>
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/**
 * Colour for the glass to bend. Clear glass over a flat background reads as a
 * grey slab, so each glass section gets glows right behind its cards. They are
 * plain radial gradients (the glass can't see filters or masks) and scroll
 * with the page, so cards and glows move together.
 */
function Glow({ className }: { className: string }) {
  return <div aria-hidden className={`pointer-events-none absolute -z-10 rounded-full ${className}`} />;
}

// Lighter than the card's dark-page default (0.62), so the glow shows through the glass.
const CARD_TINT = 0.4;
const AMBER = "bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--signal)_55%,transparent),color-mix(in_oklab,var(--signal)_14%,transparent)_55%,transparent)]";

const STEPS = [
  ["Choose a folder", "Open Signal and pick the folder you want to share. Nothing uploads."],
  ["Open a channel", "Signal starts a temporary Cloudflare tunnel and a random passcode. No server of yours involved."],
  ["Send the link", "Share the link and the passcode separately. Your recipient enters it and browses the folder."],
  ["Watch it live", "Every download shows up in real time: progress, speed and completion, on your dashboard."],
] as const;

const FEATURES = [
  { Icon: HardDrive, title: "Files never leave your disk", body: "Nothing is uploaded anywhere. Bytes stream straight from your folder to your recipient through the tunnel, with no storage in between and no size cap." },
  { Icon: Activity, title: "Live download telemetry", body: "See each file's progress, speed and status as your recipient downloads. No guessing whether it went through." },
  { Icon: KeyRound, title: "Passcode-protected, expiring links", body: "Every share gets a random passcode and an auto-close timer, from 1 hour to 7 days. Stop it instantly whenever you want." },
  { Icon: Package, title: "Whole folders, zipped on demand", body: "Recipients grab one file, a selection, or the whole folder as a single streamed zip, so nothing gets lost to browser download limits." },
  { Icon: Sparkles, title: "Nothing to configure", body: "cloudflared ships inside the app on every platform. Download, open, pick a folder, and you're sharing in under a minute." },
  { Icon: Code2, title: "Free and open source", body: "MIT licensed. Read the code, run it yourself, or send a pull request." },
] as const;

export function Landing() {
  const release = useLatestRelease();
  const detected = detectPlatform();
  const cards = release && release !== "error" ? platformCards(release.assets) : null;
  const mine = cards?.find((c) => c.key === detected);
  const heroAsset = mine?.downloads.find((d) => d.asset)?.asset;

  return (
    <div className="relative isolate min-h-screen overflow-x-clip">
      <Glow className={`left-1/2 top-[-420px] h-[900px] w-[1300px] -translate-x-1/2 opacity-70 ${AMBER}`} />

      <div className="relative mx-auto max-w-6xl px-5 sm:px-8">
        <nav className="flex items-center justify-between gap-4 py-6">
          <a href="#top" className="flex items-center gap-2.5 font-display text-lg font-bold">
            <BeaconMark className="size-8" />
            Signal
          </a>
          <div className="hidden items-center gap-7 text-sm text-muted-foreground md:flex">
            <a className="hover:text-foreground" href="#how">How it works</a>
            <a className="hover:text-foreground" href="#features">Why Signal</a>
            <a className="hover:text-foreground" href="#download">Download</a>
          </div>
          <div className="flex items-center gap-2">
            <GlassButton asChild size="sm" material="tinted" className="bg-secondary text-secondary-foreground" icon={<Github />}>
              <a href={`https://github.com/${REPO}`} target="_blank" rel="noreferrer" aria-label="Signal on GitHub">
                <span className="hidden sm:inline">GitHub</span>
              </a>
            </GlassButton>
            <GlassButton asChild size="sm" material="tinted" className="bg-primary text-primary-foreground" icon={<Heart />}>
              <a href="https://buymeacoffee.com/hindzsight" target="_blank" rel="noreferrer">Support</a>
            </GlassButton>
          </div>
        </nav>

        <header id="top" className="flex flex-col items-center pb-20 pt-14 text-center sm:pt-20">
          <span className="rounded-full border border-primary/30 bg-primary/12 px-3 py-1 font-mono text-xs text-primary">
            Free · open source
          </span>
          <h1 className="mt-7 max-w-3xl text-5xl font-bold leading-[1.02] sm:text-7xl">
            Beam a folder,
            <br />
            not a <em className="not-italic text-primary">server</em>.
          </h1>
          <p className="mt-6 max-w-2xl text-lg text-muted-foreground">
            Signal turns any folder on your computer or phone into a temporary,
            passcode-protected download link. No uploads, no storage limits, no account
            for your recipient. Files stream straight off your disk through a Cloudflare
            tunnel, and stop the moment you say so.
          </p>
          <div className="mt-9 flex flex-col items-center gap-3 sm:flex-row">
            <GlassButton
              asChild
              size="lg"
              material="tinted"
              className="bg-primary text-primary-foreground"
              icon={<ArrowDown />}
            >
              <a href={heroAsset?.browser_download_url ?? RELEASES}>
                {heroAsset && mine ? `Download for ${mine.name}` : "Download Signal"}
              </a>
            </GlassButton>
            <GlassButton asChild size="lg" material="tinted" className="bg-secondary text-secondary-foreground">
              <a href="#download">See all downloads</a>
            </GlassButton>
          </div>
          <p className="mt-5 text-sm text-muted-foreground">
            macOS · Windows · Linux · Android<span className="hidden sm:inline"> ·</span>{" "}
            <a className="mt-1 block underline underline-offset-4 hover:text-foreground sm:mt-0 sm:inline" href={`https://github.com/${REPO}#readme`}>
              or run it from source
            </a>
          </p>
          <DemoWindow
            src="demo.html"
            label="Signal · dashboard"
            title="Live demo of the Signal dashboard"
            className="mt-14 max-w-4xl"
            frameClassName="h-[640px] sm:h-[760px]"
          />
        </header>

        <section id="how" className="py-20">
          <SectionHead eyebrow="How it works" title="Four steps. Nothing to install for them.">
            Your recipient just clicks a link. Signal is the only thing that runs on your side.
          </SectionHead>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([title, body], i) => (
              // Each card gets the same glow behind it, so all four read as the same glass.
              <div key={title} className="relative isolate">
                <Glow className={`left-1/2 top-1/2 h-[125%] w-[115%] -translate-x-1/2 -translate-y-1/2 ${AMBER}`} />
                <GlassCard tint={CARD_TINT} className="h-full p-6">
                  <p className="font-mono text-xs font-semibold tracking-[0.2em] text-primary">0{i + 1}</p>
                  <h3 className="mt-3 text-lg font-semibold">{title}</h3>
                  <p className="mt-2 text-sm opacity-75">{body}</p>
                </GlassCard>
              </div>
            ))}
          </div>
        </section>

        <section id="features" className="py-20">
          <SectionHead eyebrow="Why Signal" title={`Built for "I just need to send this," not a storage product.`} />
          <div className="mt-10 grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ Icon, title, body }) => (
              <div key={title} className="bg-card/85 p-7">
                {/* A small glass chip over its own glow, so it has colour to bend. */}
                <div className="relative isolate size-12">
                  <Glow className={`-inset-4 ${AMBER}`} />
                  <GlassCard tint={0.3} className="grid size-12 place-items-center rounded-2xl text-primary">
                    <Icon className="size-5" />
                  </GlassCard>
                </div>
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="py-20">
          <SectionHead eyebrow="The recipient side" title="No install, no account, just a link.">
            Your recipient opens the link, enters the passcode you sent separately, and browses.
          </SectionHead>
          <div className="mt-10 grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
            <ul className="flex flex-col gap-6 text-sm text-muted-foreground">
              {[
                ["Unlock with the passcode.", "The link alone shows nothing. Try the demo passcode under the form."],
                ["Browse the folder.", "Files and subfolders, sizes included, right in the browser."],
                ["Grab everything at once.", "Select files or whole folders, and Signal bundles them into a single zip."],
              ].map(([lead, rest]) => (
                <li key={lead}>
                  <b className="block text-base text-foreground">{lead}</b>
                  {rest}
                </li>
              ))}
            </ul>
            <DemoWindow
              src="recipient-demo.html"
              label="trycloudflare.com · recipient view"
              title="Live demo of the page a recipient sees"
              frameClassName="h-[600px]"
            />
          </div>
        </section>

        <section id="download" className="py-20">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <SectionHead eyebrow="Download" title="Get Signal" />
            <span className="rounded-full border border-border bg-card/80 px-3 py-1.5 font-mono text-xs text-muted-foreground">
              {release === null ? "checking GitHub for the latest release…" : release === "error" ? "couldn't reach GitHub" : `${release.version} · live from GitHub Releases`}
            </span>
          </div>
          <div className="relative isolate mt-10 grid gap-4 sm:grid-cols-2">
            <Glow className={`left-0 top-1/2 h-[130%] w-full -translate-y-1/2 ${AMBER}`} />
            {(cards ?? platformCards([])).map((card) => {
              const recommended = card.key === detected;
              return (
                <GlassCard key={card.key} tint={CARD_TINT} className="flex flex-col gap-5 p-6">
                  <div className="flex items-center gap-4">
                    <Logo icon={card.icon} className="size-8 shrink-0" />
                    <div>
                      {recommended && <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">Recommended for you</p>}
                      <h3 className="text-xl font-semibold">{card.name}</h3>
                      <p className="text-sm opacity-70">{card.sub}</p>
                    </div>
                  </div>
                  <div className="mt-auto flex flex-wrap gap-2">
                    {card.downloads.map(({ label, asset }) => (
                      <GlassButton
                        key={label}
                        asChild
                        material={recommended ? "tinted" : "clear"}
                        tint={recommended ? undefined : 0.18}
                        className={recommended ? "bg-primary text-primary-foreground" : ""}
                        icon={<ArrowDown />}
                      >
                        <a href={asset?.browser_download_url ?? RELEASES}>
                          {asset ? `${label} · ${fmtSize(asset.size)}` : label}
                        </a>
                      </GlassButton>
                    ))}
                  </div>
                </GlassCard>
              );
            })}
          </div>
          <p className="mt-8 max-w-3xl text-sm text-muted-foreground">
            Builds are not code-signed, so your OS warns on first launch. On Windows, click{" "}
            <b className="text-foreground">More info → Run anyway</b>. On Mac, right-click the app →{" "}
            <b className="text-foreground">Open</b>; if it says the app "is damaged", run{" "}
            <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">xattr -cr /Applications/Signal.app</code>{" "}
            once. On Android, let your browser <b className="text-foreground">install unknown apps</b>, then grant{" "}
            <b className="text-foreground">All files access</b> on first launch. Details in the{" "}
            <a className="underline underline-offset-4 hover:text-foreground" href={`https://github.com/${REPO}#readme`}>README</a>.
          </p>
        </section>

        <footer className="flex flex-col gap-4 border-t border-border py-10 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>Signal · MIT licensed · © 2026 hindzsight</span>
          <div className="flex flex-wrap gap-5">
            <a className="hover:text-foreground" href={`https://github.com/${REPO}`}>Repository</a>
            <a className="hover:text-foreground" href={`https://github.com/${REPO}/blob/main/LICENSE`}>License</a>
            <a className="hover:text-foreground" href={`https://github.com/${REPO}/blob/main/RUNNING.md`}>Run from source</a>
            <a className="hover:text-foreground" href={`https://github.com/${REPO}/issues`}>Report an issue</a>
          </div>
        </footer>
      </div>
    </div>
  );
}

/**
 * A live demo in a window frame. The page inside is a real Signal screen with
 * the network faked in the browser (see vite.site.config.ts), so it can be
 * clicked through without anything being shared.
 */
function DemoWindow({ src, label, title, className = "", frameClassName = "" }: { src: string; label: string; title: string; className?: string; frameClassName?: string }) {
  return (
    <figure className={`w-full overflow-hidden rounded-2xl border border-border bg-background shadow-[0_40px_120px_-40px_#000] ${className}`}>
      <figcaption className="flex items-center gap-3 border-b border-border bg-card/90 px-4 py-2.5 text-left">
        <span aria-hidden className="flex gap-1.5">
          <i className="size-2.5 rounded-full bg-[#ff5f57]" />
          <i className="size-2.5 rounded-full bg-[#febc2e]" />
          <i className="size-2.5 rounded-full bg-[#28c840]" />
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground">{label}</span>
        <span className="ml-auto hidden shrink-0 rounded-full border border-primary/30 bg-primary/12 px-2.5 py-0.5 font-mono text-[11px] text-primary sm:inline">
          Live demo · nothing leaves your browser
        </span>
      </figcaption>
      <iframe
        src={`${import.meta.env.BASE_URL}${src}`}
        title={title}
        loading="lazy"
        allow="clipboard-write"
        className={`block w-full ${frameClassName}`}
      />
    </figure>
  );
}

function SectionHead({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="max-w-2xl">
      <p className="font-mono text-xs font-semibold uppercase tracking-[0.24em] text-primary">{eyebrow}</p>
      <h2 className="mt-3 text-3xl font-bold sm:text-4xl">{title}</h2>
      {children && <p className="mt-3 text-muted-foreground">{children}</p>}
    </div>
  );
}
