import { AgentInstall, AgentPick, InstallCommand } from "./AgentInstall";
import { Nav } from "./Nav";
import { SITE } from "@/lib/site";
import "./hero.css";

export function Hero() {
  return (
    <header className="hero">
      <Nav />
      <div className="hero__body">
        <h1>Put a crew<br /> on it.</h1>
        <img className="hero__art" src="/crew-keycaps.webp" width={831} height={675} fetchPriority="high" alt="" />
        <div className="hero__copy">
          <p className="hero__lead">
            capcomd is a durable orchestration CLI and MCP server for swarms of coding agents, each in its own cloud VM or container.
          </p>
          <p className="hero__harnesses">
            <span>Works with</span> <AgentPick id="claude" /> <AgentPick id="codex" /> <AgentPick id="hermes" />
          </p>
          <div className="hero__install" id="install">
            <InstallCommand cmd="brew install MarvinAmador7/tap/capcomd" />
            <AgentInstall />
          </div>
        </div>
      </div>
      <div className="hero__fine">
        <p>Open source. Built for macOS and Linux.</p>
        <a href={SITE.repo}>View on GitHub <span aria-hidden="true">↗</span></a>
      </div>
    </header>
  );
}
