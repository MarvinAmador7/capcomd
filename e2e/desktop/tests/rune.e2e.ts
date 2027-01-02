import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { daemonEnv, writeAgentProfiles } from '../harness/daemon.ts';
import { readState } from '../harness/state.ts';
import { get } from 'node:http';
import { SESSION_DIR, sessionPaths } from '../harness/paths.ts';
import { readTokenFile } from '../harness/token.ts';
import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { GOAL_FIELD, maybeShot, projects, appWindow, localProject, rememberProject } from './support.ts';

test.describe('Rune desktop', { tags: ['smoke'] }, () => {
  test('Browse opens the native folder picker and returns the chosen project', { tags: ['setup', 'composer'] }, async ({ app, screen, desktop }) => {
    rememberProject('apple');
    await app.open();
    const win = appWindow(screen);
    // + attaches files once a project is chosen; another folder is behind ⌘O.
    const browse = () => desktop.keyboard.press('Meta+o');
    await browse();
    const use = screen.getByRole('button', /^Use This Folder$/);
    await use.waitFor();
    await screen.getByRole('button', /^Cancel$/).tap();
    await expect(use).toHaveCount(0);
    await browse();
    await use.tap();
    await expect(win.getByTestId('repo')).toHaveAccessibleName('apple');
    await expect(win.getByTestId('branch')).toHaveValue(/^main$/);
  });

  test('Home starts empty, and the words alone start a new project in its own folder', { tags: ['composer', 'run'], timeout: 120_000 }, async ({ app, screen, desktop }) => {
    const made = join(sessionPaths().home, 'Projects', 'fig-farm');
    rmSync(made, { recursive: true, force: true });
    writeFileSync(join(SESSION_DIR, 'desktop.json'), JSON.stringify({ finished: true }));
    try {
      await app.open();
      const win = appWindow(screen);
      const goal = win.getByRole('textbox', GOAL_FIELD);
      await expect(win.getByTestId('repo')).toHaveAccessibleName('New project');
      await expect(win.getByTestId('lead')).toHaveCount(0);
      await goal.fill('A page for a fig farm [nochange]');
      await expect(win.getByTestId('repo')).toHaveAccessibleName(/^fig-farm/);
      // The menu opens with the name selected: typing gives another one, and Return keeps it.
      await win.getByTestId('repo').tap();
      await expect(win.getByTestId('project-name')).toHaveValue(/^fig-farm/);
      for (const key of 'fig-farm') await desktop.keyboard.press(key);
      await expect(win.getByTestId('project-name')).toHaveValue('fig-farm');
      await maybeShot(app, 'new-project-menu');
      await desktop.keyboard.press('Enter');
      await expect(win.getByTestId('repo')).toHaveAccessibleName('fig-farm');
      await win.getByTestId('start').tap();
      await expect(win.getByRole('textbox', /^Message /)).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => existsSync(join(made, '.capcomd', 'config.json'))).toBe(true);
      // No repository is started in it.
      expect(existsSync(join(made, '.git'))).toBe(false);
      await maybeShot(app, 'new-project-thread');
    } finally { rmSync(made, { recursive: true, force: true }); }
  });

  test('a first message to a new project gets an agent', { tags: ['composer', 'run'] }, async ({ app, screen }) => {
    const done = localProject('hello');
    try {
      await app.open();
      const win = appWindow(screen);
      await expect(win.getByTestId('branch')).toHaveValue(/^main$/);
      await win.getByRole('textbox', GOAL_FIELD).fill('Hi');
      await win.getByTestId('start').tap();
      // The agent's thread, with its own message box, replaces the wait.
      await expect(win.getByRole('textbox', /^Message /)).toBeVisible({ timeout: 60_000 });
      await expect(win.getByTestId('start-error')).toHaveCount(0);
      // What you say next joins the conversation, and the agent takes it up.
      const reply = win.getByRole('textbox', /^Message /);
      await reply.fill('And how are you?');
      await win.getByRole('button', 'Send message').tap();
      await expect(win.getByText('And how are you?', { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(reply).toHaveValue('');
      await maybeShot(app, 'first-message');
    } finally { done(); }
  });

  test('the button that sends a message stops the work, and the next message goes on from there', { tags: ['composer', 'run'], timeout: 120_000 }, async ({ app, screen }) => {
    const done = localProject('stops');
    try {
      await app.open();
      const win = appWindow(screen);
      await expect(win.getByTestId('branch')).toHaveValue(/^main$/);
      await win.getByRole('textbox', GOAL_FIELD).fill('Look around [listen:90] [nochange]');
      await win.getByTestId('start').tap();
      const stop = win.getByRole('button', 'Stop', { exact: true });
      await stop.waitFor({ timeout: 60_000 });
      await maybeShot(app, 'rune-stop');
      await stop.tap();
      await expect(stop).toHaveCount(0, { timeout: 20_000 });
      // The thread stays where it is, and takes the next message.
      const reply = win.getByRole('textbox', /^Message /);
      await reply.fill('Go on [nochange]');
      await win.getByRole('button', 'Send message').tap();
      await expect(win.getByText('Go on [nochange]', { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(win.getByText('Stopped', { exact: true })).toHaveCount(0, { timeout: 30_000 });
    } finally { done(); }
  });

  test('files sent with a goal show in its thread, all of them in a gallery', { tags: ['composer', 'run', 'files'], timeout: 90_000 }, async ({ app, screen }) => {
    const done = localProject('hello');
    const state = readState()!;
    const post = (path: string, body: string, type: string) => JSON.parse(execFileSync('curl', ['-sS', '--fail-with-body', '--unix-socket', state.socket, '-H', `Authorization: Bearer ${readTokenFile(state.tokenPath)}`,
      '-H', `Content-Type: ${type}`, '-H', `Idempotency-Key: ${crypto.randomUUID()}`, '--data-binary', '@-', `http://localhost/v1/${path}`], { input: body, encoding: 'utf8' }));
    try {
      const files = ['one', 'two', 'three', 'four', 'five'].map((n) => post(`files?name=${n}.md`, `Notes ${n}\n`, 'application/octet-stream').id);
      const run = post('runs', JSON.stringify({ goal: 'Read my notes', repo: join(SESSION_DIR, 'projects', 'hello'), files }), 'application/json');
      expect(run.files).toHaveLength(5);
      await app.open();
      const win = appWindow(screen);
      // + opens the system's file dialog once a project is chosen.
      await win.getByRole('button', 'Attach files').tap();
      await screen.getByRole('button', /^Attach$/).waitFor();
      await screen.getByRole('button', /^Cancel$/).tap();
      await screen.getByRole('button', 'Read my notes').first().tap();
      await expect(win.getByRole('button', 'Look at one.md')).toBeVisible({ timeout: 60_000 });
      await win.getByRole('button', 'Show every file').tap();
      await expect(screen.getByRole('button', 'Look at five.md')).toBeVisible();
      await maybeShot(app, 'files-gallery');
      await screen.getByRole('button', 'Close').tap();
      await expect(screen.getByRole('button', 'Look at five.md')).toHaveCount(0);
    } finally { done(); }
  });

  test('a skill is picked with a slash, sent as a chip and read beside its thread', { tags: ['composer', 'run', 'skills'], timeout: 90_000 }, async ({ app, screen, desktop }) => {
    const done = localProject('hello');
    const skill = join(SESSION_DIR, 'projects', 'hello', '.claude', 'skills', 'tide-table');
    try {
      mkdirSync(join(skill, 'guides'), { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), '---\nname: tide-table\ndescription: Reads a tide table.\n---\n# Tide table\n\n## Find the port\n\nStart with [the ports](guides/ports.md).\n\n## Read the row\n\nHigh water first.\n');
      writeFileSync(join(skill, 'guides', 'ports.md'), '# Ports\n\nHarwich is the usual one.\n');
      await app.open();
      const win = appWindow(screen);
      await expect(win.getByTestId('branch')).toHaveValue(/^main$/);
      await win.getByRole('textbox', GOAL_FIELD).tap();
      await win.getByRole('textbox', GOAL_FIELD).fill('Use /tide');
      await expect(win.getByTestId('skill-0')).toBeVisible({ timeout: 10_000 });
      await maybeShot(app, 'skill-picker');
      await desktop.keyboard.press('Enter');
      await expect(win.getByTestId('skill-0')).toHaveCount(0);
      await win.getByTestId('start').tap();
      await expect(win.getByRole('textbox', /^Message /)).toBeVisible({ timeout: 60_000 });
      // The chip in the sent message opens the skill beside the thread, and its links open there too.
      await win.getByRole('link', 'tide-table').first().tap();
      await expect(win.getByText('High water first.')).toBeVisible({ timeout: 10_000 });
      await maybeShot(app, 'skill-reader');
      await win.getByRole('button', 'ports.md').tap();
      await expect(win.getByText('Harwich is the usual one.')).toBeVisible({ timeout: 10_000 });
      await win.getByTestId('skill-close').tap();
      await expect(win.getByText('Harwich is the usual one.')).toHaveCount(0);
      await expect(win.getByRole('textbox', /^Message /)).toBeVisible();
    } finally { done(); }
  });

  test('a project that cannot start says why and gives the goal back', { tags: ['composer', 'run'] }, async ({ app, screen }) => {
    const done = localProject('refused', { refusePush: true });
    try {
      await app.open();
      const win = appWindow(screen);
      await expect(win.getByTestId('branch')).toHaveValue(/^main$/);
      await win.getByRole('textbox', GOAL_FIELD).fill('Hi');
      await win.getByTestId('start').tap();
      await expect(win.getByText("This project couldn't start")).toBeVisible({ timeout: 60_000 });
      await expect(win.getByText(/git push failed/)).toBeVisible();
      await maybeShot(app, 'start-failed');
      await win.getByTestId('retry').tap();
      await expect(win.getByRole('textbox', GOAL_FIELD)).toHaveValue('Hi');
    } finally { done(); }
  });

  test('the native window exposes Home, history and Settings', async ({ app, screen }) => {
    await app.open();
    const goal = screen.getByRole('textbox', GOAL_FIELD);
    await goal.waitFor();
    await maybeShot(app, 'rune-home');
    await screen.getByRole('button', 'Run history').tap();
    await expect(screen.getByRole('textbox', 'Find a run by title or ID')).toBeVisible();
    await screen.getByRole('button', 'Settings').tap();
    await screen.getByRole('button', 'Interface').tap();
    await screen.getByRole('radio', 'Sidebar left').tap();
    await maybeShot(app, 'rune-settings');
    await screen.getByRole('radio', 'Tabs above').tap();
    await expect(screen.getByTestId('settings-title')).toContainText('Interface');
    await screen.getByTestId('settings-page-accounts').tap();
    await screen.getByTestId('login-claude-docker').tap();
    await expect(screen.getByText(/Automatic sign-in is unavailable/)).toBeVisible();
  });
  test('the sidebar layout reaches every page beside the goal', async ({ app, screen, desktop }) => {
    rememberProject('plain', { layout: 'Left' });
    await app.open();
    const win = appWindow(screen);
    await expect(win.getByTestId('branch')).toHaveValue(/^main$/);
    await maybeShot(app, 'sidebar-home');
    await win.getByRole('button', 'Run history').tap();
    await expect(win.getByRole('textbox', 'Find a run by title or ID')).toBeVisible();
    await win.getByRole('button', 'Agents').tap();
    await win.getByTestId('free-plain-planner').waitFor();
    await maybeShot(app, 'sidebar-team');
    await win.getByRole('button', 'Home').tap();
    await expect(win.getByRole('textbox', GOAL_FIELD)).toBeVisible();
    await desktop.waitForWindow(() => win.getByRole('button', 'Settings').tap());
    await expect(screen.getByTestId('settings-title')).toBeVisible();
  });

  test('the first-run guide reaches a configured project and can finish without starting', async ({ app, screen, desktop }) => {
    rememberProject('plain');
    await app.open();
    const win = appWindow(screen);
    await desktop.waitForWindow(() => win.getByTestId('settings').tap());
    await screen.getByTestId('settings-page-about').tap();
    await screen.getByTestId('guide').tap();
    await win.getByTestId('guide-start').waitFor();
    await maybeShot(app, 'rune-welcome');
    await win.getByTestId('guide-start').tap();
    await win.getByTestId('finish').tap();
    await win.getByTestId('crew-next').waitFor();
    await maybeShot(app, 'rune-crew');
    await win.getByTestId('crew-next').tap();
    await win.getByTestId('inspect').tap();
    await win.getByText('What should your crew build first?').waitFor();
    await win.getByTestId('guide-skip').tap();
    await win.getByTestId('guide-open').tap();
    await win.getByText('What are we building?').waitFor();
  });

  test('the team loads the planner profile from the active project', async ({ app, screen }) => {
    rememberProject('plain');
    await app.open();
    const win = appWindow(screen);
    await win.getByTestId('team').tap();
    await win.getByTestId('free-plain-planner').tap();
    await win.getByTestId('member-settings').tap();
    const providers = win.getByTestId('field-harness.provider');
    await providers.waitFor();
    await expect(providers.getByRole('button', 'Claude Code')).toBeVisible();
    await expect(providers.getByRole('button', 'Codex')).toBeVisible();
    // A choice saves at once: it is there when the page is opened again.
    const effort = win.getByTestId('field-harness.effort');
    const settings = win.getByTestId('member-settings');
    try {
      await effort.getByRole('button', 'High').tap();
      await expect(settings).toHaveValue(/high effort/);
      await win.getByTestId('back').tap();
      await win.getByTestId('free-plain-planner').tap();
      await expect(settings).toHaveValue(/high effort/);
    } finally {
      const session = readState();
      if (session) writeAgentProfiles(session.sessionDir);
    }
    await maybeShot(app, 'rune-profile');
  });

  test("a member's face is built beside their page and kept in their profile", async ({ app, screen }) => {
    rememberProject('plain');
    const folder = join(projects.plain, '.capcomd', 'profiles');
    const had = existsSync(folder);
    const file = join(folder, 'nova.yaml');
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, 'schema: capcomd.profile/v2\nname: nova\nidentity: { title: Nova }\nharness: { provider: claude, auth: subscription }\n');
    try {
      await app.open();
      const win = appWindow(screen);
      await win.getByTestId('team').tap();
      await win.getByTestId('free-plain-nova').tap();
      await win.getByTestId('member-face').tap();
      // Pressed one after another, without waiting for each to be saved.
      await win.getByTestId('face-part-wide').tap();
      await win.getByTestId('face-tab-Top').tap();
      await win.getByTestId('face-part-accessory-cap').tap();
      await win.getByTestId('face-colour-orange').tap();
      await expect.poll(() => readFileSync(file, 'utf8')).toMatch(/palette: orange(?!-)/);
      const kept = readFileSync(file, 'utf8');
      expect(kept).toMatch(/eyes: wide/);
      expect(kept).toMatch(/accessory: cap/);
      await maybeShot(app, 'rune-face');
      await win.getByTestId('face-undo').tap();
      await expect.poll(() => readFileSync(file, 'utf8')).not.toMatch(/palette: orange(?!-)/);
    } finally {
      rmSync(had ? file : folder, { recursive: true, force: true });
    }
  });

  test('a local run can be reopened from the project list', { timeout: 60_000 }, async ({ app, screen, desktop }) => {
    // A real goal branch must have a reachable remote. The normal fixture
    // names a fictional GitHub project to exercise the no-login path.
    const session = readState();
    if (!session) throw new Error('No desktop session');
    const config = join(projects.plain, '.capcomd', 'config.json');
    const original = readFileSync(config);
    const goal = 'test workspace ' + Date.now();
    const fork = 'test fork ' + Date.now();
    const git = (...args: string[]) => execFileSync('git', args, {
      env: daemonEnv(session.sessionDir), cwd: projects.plain, encoding: 'utf8',
    }).trim();
    const origin = git('remote', 'get-url', 'origin');
    const remote = mkdtempSync(join(session.sessionDir, 'rune-origin-'));

    try {
      git('clone', '-q', '--bare', projects.plain, remote);
      git('remote', 'set-url', 'origin', remote);
      writeFileSync(config, JSON.stringify({ env: { CAPCOMD_REPO: remote, CAPCOMD_MERGE_MODE: 'direct', CAPCOMD_MERGE_TARGET: 'main' } }));
      rememberProject('plain');
      await app.open();
      const win = appWindow(screen);
      await desktop.waitForWindow(() => win.getByTestId('settings').tap());
      await screen.getByTestId('settings-page-about').tap();
      await screen.getByTestId('guide').tap();
      await win.getByTestId('guide-start').tap();
      await win.getByTestId('finish').tap();
      await win.getByTestId('crew-next').tap();
      await win.getByTestId('inspect').tap();
      // Docker is off here: if it is the default, one press gives way to this Mac.
      const place = win.getByTestId('place');
      if (await place.getAttribute('value') === 'Isolated') await place.tap();
      await expect(place).toHaveValue('Local');
      await win.getByTestId('planner').tap();
      await win.getByRole('radio', 'High').tap();
      await win.getByTestId('model-list').getByText(/^Opus 5\.5/).first().tap();
      await expect(win.getByTestId('planner')).toHaveAccessibleName(/Opus 5\.5, High effort/);
      await win.getByRole('textbox', GOAL_FIELD).fill(goal + ' [nochange]');
      await expect(win.getByRole('button', 'Start the project')).toBeEnabled();
      await desktop.keyboard.press('Enter');
      await win.getByText('Your crew is on it.').waitFor({ timeout: 20_000 });
      await win.getByTestId('guide-open').tap();
      await win.getByTestId('thread-menu').waitFor({ timeout: 20_000 });
      await win.getByText(/fixed sum/).first().waitFor({ timeout: 30_000 });
      // Tool calls stay out of the conversation until somebody asks for them in the thread's menu.
      const steps = win.getByRole('button', /Edit\s+src\/sum\.ts/).first();
      await expect(steps).toHaveCount(0);
      await win.getByTestId('thread-menu').tap();
      await win.getByRole('menuitem', 'Show tool calls').tap();
      // One tool call is its own row; pressing it shows its arguments and result.
      await steps.waitFor({ timeout: 30_000 });
      await maybeShot(app, 'rune-thread');
      await win.getByTestId('search').tap();
      await win.getByTestId('palette-query').fill('rename');
      await win.getByTestId('match-0').waitFor();
      await desktop.keyboard.press('Enter');
      await win.getByTestId('title').fill('local planner');
      await win.getByTestId('save-title').tap();
      await win.getByRole('button', 'local planner').first().waitFor();
      await steps.tap();
      await win.getByText('Arguments', { exact: true }).first().waitFor();
      await maybeShot(app, 'rune-project');
      await win.getByRole('button', 'Expand pane').first().tap();
      await expect(win.getByRole('button', 'Collapse pane')).toBeVisible();
      await maybeShot(app, 'rune-expanded');
      await desktop.keyboard.press('Escape');
      await win.getByTestId('thread-menu').waitFor();
      // What you can do with the thread is in its menu, and its timeline is one level into the project pane.
      await win.getByTestId('thread-menu').tap();
      await win.getByRole('menuitem', 'Run board').waitFor();
      await maybeShot(app, 'rune-thread-menu');
      await win.getByTestId('overview-activity').tap();
      await win.getByText('Thread started').waitFor({ timeout: 10_000 });
      await win.getByTestId('tasks-back').tap();
      await expect(win.getByText('Thread started')).toHaveCount(0);
      // A split starts another thread of the project; one switch makes it know this conversation.
      await win.getByRole('button', 'Split right').tap();
      await win.getByRole('switch', 'Knows this thread').tap();
      await win.getByRole('textbox', 'Take it from here…').fill(fork + ' [nochange]');
      await maybeShot(app, 'rune-new-tab');
      await win.getByRole('button', 'Start the thread', { exact: true }).tap();
      await expect(win.getByRole('textbox', 'Take it from here…')).toHaveCount(0, { timeout: 20_000 });
      await expect(win.getByRole('textbox', 'Message your planner, or type / for a skill')).toHaveCount(2, { timeout: 30_000 });
      await maybeShot(app, 'rune-forked');
      await win.getByRole('button', 'Close split').last().tap();
      await expect(win.getByRole('textbox', 'Message your planner, or type / for a skill')).toHaveCount(1);
      await win.getByTestId('sidebar').tap();
      // What can be done with a thread opens from its row, over the list.
      await win.getByRole('button', 'Actions for local planner').first().tap();
      await win.getByRole('menuitem', 'Pin', { exact: true }).tap();
      await win.getByText('Pinned', { exact: true }).waitFor();
      await win.getByRole('button', 'Actions for local planner').first().tap();
      await win.getByRole('menuitem', 'Archive', { exact: true }).waitFor();
      await maybeShot(app, 'rune-row-menu');
      await win.getByRole('menuitem', 'Unpin', { exact: true }).tap();
      await expect(win.getByText('Pinned', { exact: true })).toHaveCount(0);
      // The thread sits under its folder, which the page header names too.
      await expect(win.getByRole('button', /^New thread in rune-origin-/).first()).toBeVisible();
      await expect(win.getByText(/^rune-origin-/).nth(1)).toBeVisible();
      await maybeShot(app, 'rune-sidebar');
      await win.getByTestId('sidebar').tap();
      // The sidebar slides out and the toolbar slides in: its Home button must land in the toolbar, not stay off screen.
      const top = (await win.boundingBox())!.y;
      await expect.poll(async () => ((await win.getByTestId('home').boundingBox())?.y ?? -Infinity) - top).toBeGreaterThanOrEqual(10);
      await win.getByTestId('home').tap();
      await win.getByTestId('goal').waitFor();
      // Renaming the conversation renamed the project.
      await win.getByRole('button', 'local planner', { exact: true }).first().tap();
      await win.getByTestId('search').tap();
      await win.getByTestId('palette-query').fill('run bo');
      await win.getByTestId('match-0').waitFor();
      await maybeShot(app, 'rune-palette');
      await desktop.keyboard.press('Enter');
      await expect(win.getByText('Run board')).toBeVisible();
    } finally {
      writeFileSync(config, original);
      git('remote', 'set-url', 'origin', origin);
      try {
        const token = readTokenFile(session.tokenPath);
        if (token) {
          const runs = await new Promise<string>((resolve, reject) => {
            get({ socketPath: session.socket, path: '/v1/runs', headers: { authorization: 'Bearer ' + token } }, response => {
              let body = '';
              response.on('data', chunk => { body += chunk; });
              response.on('end', () => resolve(body));
            }).on('error', reject);
          });
          for (const run of (JSON.parse(runs) as { id: string; goal: string }[]).filter(r => [goal, fork].some(g => r.goal === g + ' [nochange]'))) {
            const archive = () => spawnSync('bun', [join(session.src, 'src/cli/index.ts'), 'run', 'archive', run.id, '--json'], {
              env: daemonEnv(session.sessionDir), cwd: projects.plain, timeout: 15_000, encoding: 'utf8',
            });
            // The fork may still be working, and only a run at rest is archived.
            let done = archive();
            for (let n = 0; n < 15 && done.status !== 0 && done.stdout.includes('still working'); n++) {
              await new Promise(r => setTimeout(r, 1000));
              done = archive();
            }
            if (done.status !== 0) throw new Error(`run archive failed (${done.status ?? done.signal}): ${done.stdout}${done.stderr}`);
          }
        }
      } finally {
        rmSync(remote, { recursive: true, force: true });
      }
    }
  });
});
