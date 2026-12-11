# Handoff：Codex 凭证额度已恢复仍显示「受限」

本文保留 2026-12-11 排查时的记录和验收要求。示例中的账号和凭证标识已脱敏，复检时请替换为本机对应值。修复跟踪见 [CPA #207](https://github.com/williamxhero/CPA/issues/207)，本机验证版本为 `1.14.11+2.4.1`。原会话结论：Core 没有限制该凭证；Manager 列表用过期请求 429 压过了更新的凭证额度查询。

Tracker：`williamxhero/CPA`。改动仓库：`CPA-Manager-Plus-ex`。排查时版本：`1.14.11+2.4.0`（动手时按 AGENTS.md 升 own 段，文档-only 不升）。

假定接手者看不到原聊天。不要用「按上次讨论」补细节。用户确认「需要改」之后：先在 `williamxhero/CPA` 建 issue，再改代码；不要关 issue。

---

## 1. 现象

Quota Access 凭证列表里：

- 标签 `示例凭证 A`
- 文件 `codex-example-account@example.com-pro.json`
- 套餐 `Pro 20x`
- 健康徽章：**受限 / Limited**
- 额度列：**No quota data**（`accounts.quota_source_none`）

用户说额度已经恢复。悬停「受限」英文提示：

> Quota or rate-limit signals were observed, but the exact window is unknown. Detail: HTTP 429

对应 `accounts.health_tip_limited` + `detail: HTTP 429`，reason 走 `accounts.health_reason_limited_request`。

这是界面误判，不是 Core 选路把凭证停了。

---

## 2. 现场证据（2026-12-10 约 22:10，本机）

身份：

| 项 | 值 |
|---|---|
| label | 示例凭证 A |
| email | account@example.com |
| auth_index | `<auth_index>` |
| resource_id | `<resource_id>` |
| Core 文件状态 | `disabled=false`，`status=active`，`unavailable=false`，`failed=0`，`cooldowns=[]` |

Core `GET /v0/management/auth-files`（8317）：该文件 active。

Manager `GET /usage-service/credential-quota?authIndex=<auth_index>`（18317）`lastSuccess.windowsJson`：

- `queryStatus=success`，`planType=pro`
- 窗口 `primary`：`usedPercent=0`，`remainingFraction=1`，`sourceStatus=allowed`，`limitWindowSeconds=604800`
- `resetAt=2026-12-17T14:08:39Z`
- `observedAtMs=1796911719000` → **2026-12-10 22:08:39 +08**
- `windowInventoryComplete=true`

浏览器 `localStorage['cpa.accounts.credential-quota-windows.v1']` 已有同一周窗口 `remainingPercent=100`，`observedAtMs` 同上。

历史最近请求（同一 storage 的 history item）：

| 时间 (local +08) | 结果 |
|---|---|
| 2026-12-06 03:38:52 | HTTP 200 |
| 2026-12-06 08:25–08:30 | 连续 8 次 HTTP 429 |
| 之后 | **没有再打到这个凭证** |

最后一次请求：`timestamp_ms=1796517021203`（2026-12-06 08:30:21），`fail_status_code=429`。比额度查询早约 4.5 天。

结论：上游周额度已恢复至 100%，查询成功；列表健康仍钉在 4.5 天前的请求 429。

复现不必再打上游。用下面第 6 节的纯前端夹具即可变红。

---

## 3. 根因

健康判定在 `resolveHealthStatus`（`apps/web/src/features/accounts/model/accountListPresentation.ts`）。请求 429 经 `resolveAccountRequestQuotaEvidence` → `isAccountRequestQuotaEvidenceCurrent` → `hasAccountQuotaLimitEvidence`，在约 1033 行变成 `status: 'limited'`。

是否过时只看行上的额度摘要：

```219:228:apps/web/src/features/accounts/model/accountHealthEvidence.ts
const getConfirmedQuotaEvidenceObservedAtMs = (row: AccountRow): number => {
  if (
    row.quota.status !== 'ok' &&
    row.quota.status !== 'low' &&
    row.quota.status !== 'exhausted'
  ) {
    return 0;
  }
  return Math.max(row.quota.fetchedAtMs ?? 0, row.quota.observedQuotaAtMs ?? 0);
};
```

`isAccountRequestQuotaEvidenceCurrent`：`evidence.request.timestamp_ms > newerConfirmedQuotaAtMs`。

现场这一行 `quota.status` 不是 ok/low/exhausted（列表额度列是 No quota data），比较时间按 **0**。于是 2026-12-06 的 429 永远「当前」。

`resolveHealthStatus` **已经**从 `quotaWindows` 算出 `hasCurrentAvailableCredentialQuota`（Codex 窗口 remainingPercent > 0），并用来跳过 `resolveCodexLimitKind`。它**没有**用来让请求 429 过时。`hasQuotaLimitEvidence` 仍先赢。

已有测试只覆盖「行摘要 `status:'ok'` 且 `fetchedAtMs` 更新」：

- `accountHealthEvidence.test.ts`：`keeps the latest request quota until newer confirmed quota data replaces it`
- `accountListPresentation.test.ts`：`lets a newer successful request retire an older runtime 429 conclusion`

缺口：行摘要仍是 unknown / 无 fetchedAtMs，但 **host 凭证窗口**（`source:'codex'`，`remainingPercent>0`，`observedAtMs` 晚于 429）已经成功。这正是现场。

相关但次要：`applyCodexMainInventoryToQuotaSummary` 会把窗口 remaining 写进 `row.quota.status`，**不写** `fetchedAtMs` / `observedQuotaAtMs`。即便 inventory 贴上了，`getConfirmedQuotaEvidenceObservedAtMs` 仍可能是 0。`codexMainInventory` 故意不进 localStorage，首屏可能 `currentCodexMainInventory` 为空，于是 `applyCodexMainInventoryToQuotaSummary` 不跑，额度列 No quota data。健康误判的充分条件仍是过期 429 比较时间。

---

## 4. 要交付的行为

产品契约（本 handoff 的验收定义）：

**算恢复（不再因该 429 显示受限）**

Codex 凭证同时满足：

1. 健康输入里有凭证额度窗口：`source === 'codex'`，`observedAtMs` 有限且 **大于** 该 429 的 `timestamp_ms`；
2. 这些窗口的 `remainingPercent` 均为有限且 **> 0**（与现有 `hasCurrentAvailableCredentialQuota` 一致）；
3. Core 未禁用、无当前配额冷却。

则请求 429 **不算当前**。列表健康不得因它保持 `limited`。在没有其它负向证据时，应为可用（或由窗口自身的 remaining 决定，不得是「窗口未知」的受限）。

**仍算受限**

1. 429 的 `timestamp_ms` **晚于** 窗口 `observedAtMs`（轮询尚未看到这次打满）。
2. 窗口 remaining 为 0 / exhausted → 走现有耗尽/窗口文案，不是「HTTP 429 窗口未知」。
3. 更新的成功请求已经取代 429（现有测试，保持）。
4. 行摘要 `status` 为 ok/low/exhausted 且 `fetchedAtMs`/`observedQuotaAtMs` 晚于 429（现有测试，保持）。

**非目标**

- 不改 Core 选路、冷却、重试契约（CPA#120 / #104）。
- 不靠「再打一次成功请求」当唯一恢复手段。
- 不把「No quota data」首屏空白当成必须同 PR 修完的范围；若顺手把窗口观测时间写进摘要，可以，但验收以健康徽章为准。
- 不改其它 provider 的 429 语义，除非同一函数被它们共用且测试证明行为本应一致。

---

## 5. 建议改哪里

优先最小缝：`isAccountRequestQuotaEvidenceCurrent` / `getConfirmedQuotaEvidenceObservedAtMs` 的比较集，让 **已传入健康判定的 Codex 可用窗口** 提供 `observedAtMs`。

`resolveHealthStatus` 已经有 `quotaWindows`。不要只改 `AccountsPage` 的拼装；判定必须在 presentation/evidence 层可单测。

可选加固（非验收必须）：`applyCodexMainInventoryToQuotaSummary` 写入窗口 `observedAtMs`（或等价 fetched 时间），避免摘要 status 已是 ok 但比较时间仍为 0。

不要用「忽略所有历史 429」或固定 TTL。时间比较语义已经存在，补的是 **窗口也是合格的确认额度证据**。

---

## 6. 测试（必红再绿）

在 `accountListPresentation.test.ts`（必要时 `accountHealthEvidence.test.ts`）加夹具，对齐现场形状：

- `makeRow()`：provider `codex`，quota 摘要 **不是** ok/low/exhausted（或 `fetchedAtMs`/`observedQuotaAtMs` 缺省）。
- `requestEvidence.latestRequest` 或 `recentRequests[0]`：`failed:true`，`fail_status_code:429`，`timestamp_ms = T_429`。
- `quotaWindows`：一条 `source:'codex'`，`key` 以 `codex:` 开头，`remainingPercent:100`，`observedAtMs = T_429 + Δ`。

期望：健康 **不是** `limited` + `health_reason_limited_request`。

反例：同一窗口但 `observedAtMs = T_429 - Δ` → 仍因该 429 为 `limited`。

现有「更新成功请求推翻 429」「ok+fetchedAtMs 推翻 429」必须保持绿。

命令：在 `CPA-Manager-Plus-ex/apps/web` 跑上述两个 test 文件。不要为了绿而放宽断言。

---

## 7. 开工清单

1. 用户已确认改（本 handoff 本身不是开工授权；用户说「按这个改 / 修」才算）。
2. `gh` 在 `williamxhero/CPA` 建一条 issue，中文正文 UTF-8 无 BOM 文件上传，回读。回复带链接。
3. 先写第 6 节测试，确认红。
4. 改 evidence/presentation，单测绿。
5. `ops/update-versions.ps1 -BumpChanged`（或只 bump Manager-Plus-ex own patch），`ops/update-versions.ps1 -Check`。不要手改 `version_generated.go`。
6. 浏览器：同一凭证徽章不再因旧 429 显示受限；额度列是否仍空白不阻塞健康验收。
7. 不关 issue。不 push、不 commit，除非用户明确要求。

---

## 8. 现场复检（可选）

本机 Manager `http://127.0.0.1:18317`，使用当前环境的管理员凭据进行只读查询。不要把 key 写进 commit。

```
GET http://127.0.0.1:8317/v0/management/auth-files
GET http://127.0.0.1:18317/usage-service/credential-quota?authIndex=<auth_index>
```

列表搜 `account@example.com`。修完后同一徽章不应再是「受限 + HTTP 429」，除非之后又出现 **晚于** 最新窗口观测时间的 429。
