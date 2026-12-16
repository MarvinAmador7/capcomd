Kind: breaking

# CHANGELOG

- **Breaking:** The host CLI now requires fresh proof for `capcomd verify RUN --ref AGENT` and `capcomd run review RUN --vfy ID`. A passed operation with insufficient proof exits 1. Check `verification.blockers` on verify or `review.verification.blockers` on review. Use `run review RUN --vfy ID --inspect-only` for the previous diagnostic exit behavior.
- Use `run review RUN --vfy ID --ref AGENT --target BRANCH` to check the expected worker and target. Agent receipts also check the current handback, commit and any check pinned at spawn. For branch verification use `verify RUN --ref BRANCH --require-verified`. Add `--require-cases` to require complete case evidence.
