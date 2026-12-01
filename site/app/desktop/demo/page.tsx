import type { Metadata } from "next";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { Reveals } from "@/components/Reveals";
import { HeroReel } from "@/components/desktop/HeroReel";
import { StartLumen } from "@/components/desktop/StartLumen";
import "../desktop.css";

export const metadata: Metadata = {
  title: "Try a desktop run · capcomd",
  description: "Follow an example crew from the first goal to the planner’s request to open a pull request.",
  alternates: { canonical: "/desktop/demo/" },
};

export default function DesktopDemo() {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <Nav home={false} current="desktop" />
      <main id="main" tabIndex={-1}>
        <header className="dt-hero__words">
          <a href="/desktop/">← Desktop</a>
          <h1 className="dt-h1">Try a desktop run.</h1>
          <p className="dt-sub">Explore the example crew’s threads and answer the planner.</p>
        </header>
        <div className="dt-hero__win"><HeroReel /></div>
        <StartLumen />
      </main>
      <Footer />
      <Reveals />
    </>
  );
}
