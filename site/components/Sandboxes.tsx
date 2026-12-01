import { RUNTIME_PATHS } from "@/lib/runtime-icons";
import "./sandboxes.css";

/** boxd's mark, as boxd.sh draws it in its header (one path; coloured by the text around it). */
const BoxdMark = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true"><path d="M2 0h20a2 2 0 0 1 2 2v20a2 2 0 0 1-2 2H6.8a2 2 0 0 1-2-2v-.8a2 2 0 0 0-2-2H2a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2Z" /></svg>
);

export function Sandboxes() {
  return (
    <section className="sandbox" id="sandboxes" aria-labelledby="sb-title">
      <div className="sandbox__spread">
        <div className="sandbox__copy">
          <h2 id="sb-title">Every agent gets its own computer.</h2>
          <p>Each agent works on its own branch in a fresh copy of your code. Your checks run before its changes merge.</p>
        </div>
        <img className="sandbox__art" src="/agent-computers.webp" width={1280} height={853} loading="lazy" alt="" />
        <dl className="sandbox__runtimes">
          <div><dt>In the cloud</dt><dd>A dedicated boxd VM</dd></div>
          <div><dt>On your machine</dt><dd>A Docker container</dd></div>
        </dl>
      </div>
      <details className="sandbox__details">
        <summary>Compare runtimes and isolation settings</summary>
        <table className="sbx__table">
          <caption>Runtime options</caption>
          <thead>
            <tr>
              <td />
              <th scope="col"><span className="sbx__prov"><BoxdMark className="sbx__boxd" />boxd</span><small>in the cloud</small></th>
              <th scope="col">
                <span className="sbx__prov">Docker</span><small>on your machine</small>
                <span className="sbx__logos" aria-label="Docker Desktop, OrbStack, Colima or Podman">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#2496ED" d={RUNTIME_PATHS.docker} /></svg>
                  <img src="/logos/orbstack.png" alt="" width={40} height={40} />
                  <img src="/logos/colima.png" alt="" width={40} height={40} />
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#892CA0" d={RUNTIME_PATHS.podman} /></svg>
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr><th scope="row">Each agent gets</th><td>a whole VM</td><td>a container</td></tr>
            <tr><th scope="row">To start</th><td>a boxd account</td><td>no account</td></tr>
            <tr><th scope="row">An API key</th><td>never visible to the agent</td><td>visible to the agent (not a plan login)</td></tr>
            <tr><th scope="row">Limit the sites it can reach</th><td>yes, per role</td><td>no</td></tr>
          </tbody>
        </table>
        <h3>Isolation and recovery</h3>
        <dl>
          <div><dt>Inside its machine</dt><dd>An agent is unrestricted by default: every tool, open network. A profile narrows its tools, sandbox and egress; on Docker a profile that sets <code>egress</code> is refused rather than run unrestricted.</dd></div>
          <div><dt>Credentials</dt><dd>VM snapshots are scrubbed of secrets. An agent&apos;s VM holds only its own login; agents never hold push credentials, and a checks VM holds none.</dd></div>
          <div><dt>Checkpoints</dt><dd>The engine pushes each workspace to <code>refs/capcomd/checkpoints/&lt;agent&gt;</code> every 10 minutes, after each commit and at each quarter of a budget, and deletes it once the work merges.</dd></div>
          <div><dt>Continue</dt><dd>An agent stopped by a limit ends <code>failed</code> with its work on its branch. <code>spawn --continue agt</code> starts a new agent from that branch, or from the last checkpoint if it crashed or was cancelled.</dd></div>
        </dl>
      </details>
    </section>
  );
}
