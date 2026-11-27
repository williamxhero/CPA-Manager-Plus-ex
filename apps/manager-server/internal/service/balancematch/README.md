# Official balance automatic matching (#105)

`POST /usage-service/official-balance/match` uses the same Manager admin auth as
`/usage-service/official-balance`. Send `{"binding":{"scope":{...},"targets":[...]},"apply":false}`
with a current Core-issued binding. Omit `apply` to preview. The server reads the
bound Core v8 API-key group; the caller cannot supply a URL, key, or private
address exception. Use the current binding again to replace a stale automatic
registration. Existing registrations without automatic provenance are manual.

A successful HTTP response has `status` (`matched` or `unmatched`), `confidence`
(0–100, zero on `unmatched`), `candidates`, and `applied`. A match also has
`adapter`, `endpoint` and `evidence`. `reason` explains an unmatched result;
`applyReason` explains a match that an explicit apply could not register (e.g.
`manual_configuration`). Stale Core bindings or concurrent registration writes
return HTTP 409 (`identity_changed` or `configuration_conflict`).

Each candidate has `adapter` and `evidence`: `source`, `host`, `adapter`, `url`,
HTTP `status` (0 if no HTTP response), `matchedFields`, UTC `timestamp`, `score`,
and optional `reason`. Fingerprints produce evidence without any vendor request
and have no probe candidates. URLs contain only the HTTPS origin and fixed
adapter path. Neither response bodies, response headers, nor field values are
returned as evidence. `matchedFields` describes the contract, not balances; the
read-only NewAPI token contract also carries an optional narrowed
`nativeQuotaState`.

Probes are ordered DeepSeek, DeepInfra, OpenAI-compatible monetary usage
(WawAPI), then the NewAPI read-only token-usage endpoint. On the hosts where
only that token endpoint has been verified with the bound keys (`api-top.com`,
`api.layso.ai`, `kele520.com`, `api.liangrekui.com`), it is the only candidate;
the limit reduces requests and never confers a match. HTTP 200 scores 20, valid
adapter response adds 60, and JSON content type adds 20 to a valid response. The
sole leader must score at least 90 after all candidates receive their verdicts.
The default budget is four concurrent match calls, 250 ms minimum between probe
starts per normalized hostname, and ten seconds overall. No redirects, retries,
or pause actions.

For `newapi-token-usage-v1`, evidence lists `code`, `data.object` and
`data.unlimited_quota`, adding `data.total_available` only when the response
explicitly reports a finite key, and carries `nativeQuotaState` (`finite` or
`unlimited`). An absent unlimited flag, another protocol, or a duplicate field
is contract mismatch, not a match. Applying a token-usage match persists the
typed read-only contract with match provenance
(`instanceVersion=read-only-token-usage-matched-v1`); it is not an
operator-confirmed instance version and enables no money conversion. The saved
source contains no copied inference credential or ciphertext: each authorized
query resolves the exact current bound key from Core and checks its origin. An
unlimited key keeps `state=unlimited` with no remaining number, so a readback
never turns its numeric placeholder into a balance.

An access with multiple distinct keys may be fingerprinted but is not probed
or auto-registered: its binding does not identify one balance credential. OAuth
and plugin credentials and protocols still requiring NewAPI operator
confirmation (user PAT or browser session) remain outside automatic matching.
