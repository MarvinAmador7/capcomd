Kind: feature

# CHANGELOG

- fx agents now run DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash`) by default on the Vercel AI Gateway (an
  `AI_GATEWAY_API_KEY`, or `capcomd auth login fx`), instead of whatever fx picked. To run another model, set the
  profile's `model` to any AI Gateway id (`capcomd profiles set <name> --model anthropic/claude-sonnet-5`) or set
  `CAPCOMD_AGENT_MODEL`. A Grok plan login (`capcomd auth login fx grok`) still runs fx's own default.
- `capcomd auth login fx` and `capcomd auth status` check the login against that same default model, so a passing check
  means the model your fx agents run actually answers.
- An fx profile with no model now says what it runs: `fit` (capcomd_profiles, `capcomd profiles`), the profile's Model
  row and the Team screen's model chip show DeepSeek V4.1 Flash, and the chip's menu offers it. `GET /v1/profiles` rows
  carry it as `defaultModel`.
