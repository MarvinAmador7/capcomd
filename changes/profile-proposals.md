Kind: feature

# CHANGELOG

- Agents can propose a profile when none they may spawn fits the work: `capcomd profile propose <name> --extends <profile>
  --set <field>=<value>… --persona-file SOUL.md --why "…" --holds "…"` in the agent's machine (VMs and This Mac), or the
  `capcomd_profile_propose` MCP tool. Agents still can't write profiles: a proposal stops the agent until you decide,
  and only you decide it, never its planner or lead.
- In the app, the proposal shows as a card in the planner's thread and as one line with Review in Needs you, the menu bar
  and the proposing agent's thread. **Create** writes the profile to the run's project (`.capcomd/profiles/<name>/` in
  your checkout, not committed) or to All projects (`~/.capcomd/profiles/`), trusts its persona and skills, and the agent
  can spawn it right away. **Edit in Team** opens it as a draft profile page to change before you create it.
  **Decline** sends your note back to the agent.
- Anything the proposed profile could do that its proposer can't (reach more hosts, use an API key or MCP server, run on
  This Mac or with full access, spend more, spawn agents) is named in amber on the card, and Create isn't the default
  button then.
- A run can make at most 3 proposals. Set `CAPCOMD_PROFILE_PROPOSALS_MAX` (also in a project's `.capcomd/config.json`
  `env`) to change it.
- API: capability `profiles.propose`: approvals of kind `profile` (`subject.proposal`: the proposed profile, its rows and
  `powers`), decided with `POST /v1/approvals/{id}/decision` (`approve` with `place` and the optional `profile` changes,
  or `deny` with `reason`); `Agent.asked.kind`, thread `question` items with `kind: "profile"`; `profile.changed` with
  `previousVersion: 0` and `proposal` for a created profile.

# Spec

With profile proposals (capability profiles.propose): `ApprovalKind` gains `profile` (an agent proposed a profile; approved is created, denied declined) and `Decision` gains the optional `profile` (`{name, place, edited}`, a created proposal's), both additive; thread items of kind `question` gain the optional `question.kind` (`question` or `profile`) and `question.proposal` (`{name, project, place, edited}`).
