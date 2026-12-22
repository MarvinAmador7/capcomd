Kind: feature

# CHANGELOG

- Use `task recover <runId> <taskId> --vfy <verificationId> --json` to find the submitted outcome behind a check. When several match, choose one explicitly. Owners can add `evidenceRequest` to a rejection. Workers copy `repairOf` from the current submission draft and supply `evidenceRef`. Independent approvals stay in place. For verified outcomes, the named check must start after the evidence request.
