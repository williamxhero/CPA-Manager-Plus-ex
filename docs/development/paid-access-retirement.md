# Paid ACCESS retirement

The Manager no longer exposes the official-balance, balance-match, web enrollment, monetary provider-policy/recovery/migration or provider-gate endpoints. The provider page no longer reads or displays paid balance. Refresh inventory and admission use credential quota sources, and old paid items are excluded from progress readback. Historical settings, jobs, policy records and SQLite schema are retained; runtime-controls updates do not overwrite cached balance data. Previously recorded paid/associated decisions are not replayed. Upgrade does not issue a blanket clear or change a manual disable.

Credential quota remains independent: the Codex/Qwen (and other supported native protocols) refresh/recheck and protection paths remain, as do manual configuration actions, usage and cost reporting. NewAPI selected-key protection based on the retired paid observation is not a native credential quota source and no longer runs. Read-only Core auto-state can still show Core-owned decisions, including pre-existing holds.

## Outside the Manager candidate

Read-only source trace of CPA-Core-ex (`304bf167e`): `internal/api/server_management_v8.go` registers `providers/funding` and `upstream-balance/observe`; the handlers and `internal/resourcecatalog/funding_gate.go` / `upstream_balance_resume.go` process funding evidence and positive recovery. `sdk/cliproxy/auth/conductor_cooldown.go` also calls the upstream-balance exhaustion observer on matching failed inference, independently of Manager polling. A Manager-only rollout does **not** turn these Core paths off or clear previously applied holds. No corresponding implementation was found in the searched OpenCode, Qwen or Usage Keeper source routes for official-balance, provider funding or balance-low gating. Core and those repositories are outside this patch.

Historical specifications and retired feature fixtures describe the pre-retirement behavior, not the delivered surface. They must not be used as positive acceptance for these removed endpoints.
