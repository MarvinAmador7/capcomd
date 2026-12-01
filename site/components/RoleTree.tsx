import "./profiles.css";

const MICA_PROFILE = `# .capcomd/profiles/mica/profile.yaml
schema: capcomd.profile/v2
name: mica
identity:
  title: Mica
  persona: SOUL.md
harness:
  provider: claude
  auth: subscription
skills:
  - name: diff-review
  - name: regression-testing
context:
  providers:
    - name: memory
tools:
  allowed:
    - Read
    - Glob
    - Grep
    - "Bash(git diff:*)"
    - "Bash(bun test:*)"
permissions:
  report: true
children:
  allowSpawn: false`;

export function RoleTree() {
  return (
    <section className="profiles" id="roles" aria-labelledby="roles-title">
      <header className="profiles__intro">
        <h2 id="roles-title">Meet the profiles.</h2>
        <p>Give each bot its own memory, skills, and way of working. You set the limits.</p>
      </header>
      <div className="profiles__spread">
        <div className="profiles__art">
          <img src="/mica-cutaway.webp" width={1254} height={1254} loading="lazy"
            alt="Mica in cutaway, with an amber pixel heart, violet skill and memory cartridges, and an orange permissions latch." />
          <svg viewBox="0 0 1000 1000" aria-hidden="true" focusable="false">
            <path d="M680 320 L865 380 H985 M666 505 L865 510 H985 M666 565 L865 640 H985 M645 667 L865 770 H985" />
            <circle cx="680" cy="320" r="6" /><circle cx="666" cy="505" r="6" /><circle cx="666" cy="565" r="6" /><circle cx="645" cy="667" r="6" />
          </svg>
        </div>
        <div className="profiles__spec">
          <h3>Mica <em>Reviewer</em></h3>
          <dl>
            <div><dt>Soul</dt><dd>“Show me the failing case.”</dd></div>
            <div><dt>Skills</dt><dd>Diff review · Regression testing</dd></div>
            <div><dt>Memory</dt><dd>Her own conversation history and the project facts she reviews against.</dd></div>
            <div><dt>Permissions</dt><dd>Read code, run tests, report findings.</dd></div>
          </dl>
          <details>
            <summary>View profile.yaml</summary>
            <p>This example profile reads its persona from <code>SOUL.md</code>. Each named skill has a <code>SKILL.md</code> in its own folder under <code>skills/</code>. Mica keeps her own conversation across turns. Her profile’s <code>memory</code> provider also gives her project facts when she starts a review.</p>
            <pre tabIndex={0} aria-label="Example profile.yaml for Mica"><code>{MICA_PROFILE}</code></pre>
          </details>
        </div>
      </div>
    </section>
  );
}
