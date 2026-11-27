# Paid-access balance refresh

## Snapshot reads

Opening, reloading or returning to Paid Access does not schedule a balance query. Bound rows read `GET /usage-service/official-balance?binding=…`. The existing unbound fallback reads the local `GET /usage-service/full-refresh` inventory, not a refresh job. The panel may reread snapshots on its display cadence; expiry and F5 do not grant query authority.

The list renders the amount from `lastSuccess`, with that observation’s `observedAtMs` and `stale` flag. The last attempt can fail without clearing the amount or replacing its timestamp. The balance drawer opens with a snapshot too; **刷新余额** starts an explicit manual refresh, and **匹配余额来源** explicitly probes. Matching remains separate from applying a source.

An official-balance GET verifies current Core identity and reads SQLite; it never contacts the balance provider. For NewAPI, any supported published currency conversion runs during acquisition and the result is stored with the observation. Legacy native-only observations are not converted on read; they need the next successful scheduled or manual acquisition to show an amount.

## Acquisition cadence

The Manager full-refresh scheduler uses **额度刷新频率** (Quota refresh interval) from Runtime Controls (`quotaRefreshIntervalMs`, persisted in SQLite under `runtime_controls_v1`). A saved value of `0` disables regular background rounds without disabling explicit manual requests. Installations with no saved Runtime Controls retain the legacy one-hour acquisition cadence. The existing one-minute scheduler tick is a due check, not an upstream query per minute. Existing future due credits are honored; subsequent rounds use the saved interval. Credential-quota reset rechecks remain a separate backend policy path and do not query paid-access balances.
