import "./talk.css";

export function Talk() {
  return (
    <section className="conversation" id="talk" aria-labelledby="talk-heading">
      <header className="conversation__intro">
        <h2 id="talk-heading">How they talk.</h2>
        <p>A planner can ask for a closer look. A worker can send back what it finds.</p>
      </header>
      <fieldset className="conversation__views">
        <legend className="sr-only">How agents coordinate</legend>
        <input className="sr-only" type="radio" name="talk-view" id="talk-messages" aria-controls="talk-exchange" defaultChecked />
        <label htmlFor="talk-messages">Messages</label>
        <input className="sr-only" type="radio" name="talk-view" id="talk-board" aria-controls="talk-tasks" />
        <label htmlFor="talk-board">Shared board</label>

        <div className="conversation__panel" id="talk-exchange" role="region" aria-label="Example message exchange">
          <img src="/talk/messages.webp" width={1280} height={690} loading="lazy" alt="" />
          <dl>
            <div><dt>Nib → Tinker</dt><dd>Which input breaks the parser?</dd></div>
            <div><dt>Tinker → Nib</dt><dd>An empty file. I added a regression test.</dd></div>
          </dl>
        </div>
        <div className="conversation__panel" id="talk-tasks" role="region" aria-label="Example shared task board">
          <img src="/talk/board.webp" width={1280} height={690} loading="lazy" alt="" />
          <dl>
            <div><dt>Claimed by Tinker</dt><dd>Add a regression test for empty files.</dd></div>
            <div><dt>Available to claim</dt><dd>Fix the parser’s empty-file handling.</dd></div>
          </dl>
        </div>
      </fieldset>
    </section>
  );
}
