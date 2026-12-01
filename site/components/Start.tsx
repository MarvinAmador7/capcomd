import { InstallFlow } from "./AgentInstall";
import "./start.css";

export function Start() {
  return (
    <section className="start" id="start" aria-labelledby="start-title">
      <div className="start__spread">
        <header className="start__intro">
          <h2 id="start-title">Start in<br /> three steps.</h2>
          <p>Connect capcomd to the agent you already use.</p>
          <img src="/nib-return.webp" width={800} height={800} loading="lazy" alt="" />
        </header>
        <InstallFlow />
      </div>
    </section>
  );
}
