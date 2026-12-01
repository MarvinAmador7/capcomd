import type { Metadata } from "next";
import { Reveals } from "@/components/Reveals";
import { InstallCommand } from "@/components/AgentInstall";
import { Footer } from "@/components/Footer";
import { Nav } from "@/components/Nav";
import { Bot } from "@/components/desktop/parts";
import { WorkspaceTour } from "@/components/desktop/WorkspaceTour";
import { SITE } from "@/lib/site";
import "./desk-page.css";

const title = "capcomd Desktop · A desk for your crew";
const description = "The native Mac workspace for coding agents. Follow a run, read agent threads side by side, and answer requests from your menu bar.";
const art = "/desktop/nib-at-the-desk.webp";

export const metadata: Metadata = {
  title, description, alternates: { canonical: "/desktop/" },
  openGraph: { type: "website", siteName: SITE.name, title, description, url: "/desktop/", images: [{ url: art, width: 1536, height: 1024, alt: "Nib at a Command-key desk with three glass panes." }] },
  twitter: { card: "summary_large_image", title, description, images: [art] },
};

const PROFILES = [
  { name: "Planner", role: "planner", seed: "agt-3f03a9" },
  { name: "Worker", role: "worker", seed: "spark" },
  { name: "Reviewer", role: "critic", seed: "mica" },
];

export default function DesktopPage() {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <Nav home={false} current="desktop" />
      <main className="desk-page" id="main" tabIndex={-1}>
        <header className="desk-intro">
          <div className="desk-intro-copy" data-load>
            <p className="desk-product">capcomd Desktop</p>
            <h1>A desk for <br />your crew.</h1>
            <p className="desk-lead">Follow your coding agents side by side. Read their work, answer a question, and send them on their way. All from your Mac.</p>
            <div className="desk-actions">
              <a href="#install" className="desk-primary">Get the Mac app <span aria-hidden="true">↓</span></a>
              <a href="#today" className="desk-link">Explore the workspace</a>
            </div>
          </div>
          <div className="desk-art"><img className="desk-hero-art" src={art} width={1536} height={1024} fetchPriority="high" alt="Nib, the orange crowned planner, working at a sculpted Command key with three glass screens." /></div>
        </header>

        <WorkspaceTour />

        <section className="desk-team" id="team" aria-labelledby="team-title">
          <div className="desk-portraits" aria-label="Example team profiles">
            {PROFILES.map(profile => (
              <figure key={profile.role}><Bot role={profile.role} seed={profile.seed} size="full" className="desk-portrait" /><figcaption>{profile.name}</figcaption></figure>
            ))}
          </div>
          <div className="desk-team-copy" data-reveal>
            <h2 id="team-title">Choose your team.</h2>
            <p>Open Team to see the profiles in your project. Read an agent’s instructions, check its skills and permissions, then give it a goal from its own pane.</p>
            <a className="desk-link" href="/#roles">Meet the profiles <span aria-hidden="true">↗</span></a>
          </div>
        </section>

        <section className="desk-native" id="native" aria-labelledby="native-title">
          <div><h2 id="native-title">Under the glass.</h2><p>A Swift and AppKit workspace, measured on the Mac. See how an agent tuned the reel while it scrolled through a crew of 17 agents.</p><a className="desk-link" href="/desktop/perf/">Read the performance log <span aria-hidden="true">↗</span></a></div>
          <figure data-reveal><p><del>68</del><span aria-hidden="true"> → </span>12.6<small> ms</small></p><figcaption>Frame time in the DeskBench reel test</figcaption></figure>
        </section>

        <section className="desk-install" id="install" aria-labelledby="install-title">
          <div><h2 id="install-title">Exclusively for Mac.</h2><p>Open capcomd from Applications to get started.</p></div>
          <div className="desk-install-steps">
            <InstallCommand label="the Mac app install command" cmd="brew install --cask MarvinAmador7/tap/capcomd-app" prompt="" iconOnly />
            <details><summary>Downloads and first launch</summary>
              <p>For the bundled build, move the app to Applications. To use its CLI in Terminal, open Settings → General → Command Line Tool and choose Install.</p>
              <p>The current Homebrew release still uses a separate CLI. You can find app downloads and version-specific instructions on <a href={`${SITE.repo}/releases`}>GitHub Releases</a>.</p>
              <p>For an ad hoc signed build, click Done at the first macOS prompt. In System Settings → Privacy &amp; Security, choose Open Anyway for capcomd.</p>
            </details>
          </div>
        </section>
      </main>
      <Footer />
      <Reveals />
    </>
  );
}
