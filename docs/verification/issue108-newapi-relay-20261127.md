# #108 中转站余额契约取证（2026-11-27）

范围：`api-top.com`、`api.layso.ai`、`kele520.com`、`api.liangrekui.com` 四台中转站，
用本地栈中已有的、由服务端 `OfficialBalanceService.ResolveMatchAccess` 解析的接入凭据，
每台仅做一次只读 `GET`，补齐匹配器可识别的 NewAPI 家族契约。

## 做法

1. 通过 `resourcecapability` 的持久化 inventory 定位 provider/credential 关系，
   再用 `ResolveMatchAccess` 拿到 base URL 与凭据；凭据只在进程内使用。
2. 探测只走仓库既有的固定传输：`https`、路径固定、`CheckRedirect` 记录状态不跟随、
   单次请求、（未知主机时）每次探测之间有主机级间隔。
3. 响应只取字段名与类型作为证据，不落库、不回显原始报文，也不记录任何凭据材料。

## 实测结果

| host | 读取方式 | 结果 | 证据语义 |
|---|---|---|---|
| `api-top.com` | `GET /api/usage/token/` + `Authorization: Bearer` | 200, `application/json` | NewAPI token_usage 契约，原生额度 |
| `api.layso.ai` | 同上 | 200, `application/json` | 同上 |
| `kele520.com` | 同上 | 200, `application/json` | 同上 |
| `api.liangrekui.com` | 同上 | 200, `application/json` | 同上 |

四台主机同时以 `/api/user/self` 作对照：三台返回 200 但 `success=false`（未登录/未提供
user 上下文），一台 401。该路径在仅有推理密钥时不是余额合同，因此不作为候选。

## 观测到的契约形状（脱敏，仅字段名与类型）

```json
{
  "code": true,
  "message": "",
  "data": {
    "object": "token_usage",
    "name": "<string>",
    "total_granted": <integer>,
    "total_used": <integer>,
    "total_available": <integer>,
    "unlimited_quota": <boolean>,
    "expires_at": <integer>,
    "model_limits": {},
    "model_limits_enabled": <boolean>
  }
}
```

判定规则（`balance.parseNewAPITokenUsageContract`）：

- `code` 必须是布尔 `true`；字符串或 false 拒绝。
- `data.object` 必须是 `token_usage`；`unlimited_quota` 必须存在。
- `total_available` 必须是**未加引号的整数字面量**；小数、字符串或缺失（有限额度时）均拒绝。
- 重复键、大小写别名重复、`error` 非 null、`success=false`、尾随内容、非 JSON 一律拒绝。

## 语义边界（不做的事）

- 不把 `total_available`/`total_granted`/`total_used` 当货币：它们是 NewAPI 原生 quota 单位，
  结果语义固定为 `key_remaining`，不写币种、不套 `500000` 或 ×7 倍率。
- 不按主机名猜测来源：四台主机没有指纹候选，必须先观测到契约才算 `matched`。
- 登记时写入的 `NewAPI` 合同来自观测本身（`instanceVersion = observed:newapi-token-usage-v1`），
  不带 conversion profile、汇率或账号标识。
- 本地四把已登记密钥的 `unlimited_quota` 均为 `true`；此时只报原生状态 `unlimited`，
  不会伪造一个有限金额。金额级余额需要带 user 上下文的会话/账号合同，超出「仅凭接入凭据」的范围。

## 回归与夹具

- 夹具：`apps/manager-server/internal/balance/testdata/newapi-token-usage-unlimited.json`、
  `newapi-token-usage-finite.json`（合成值，真实形状，无主机名/账号/凭据）。
- 协议回归：`internal/balance/probe_newapi_test.go`（接受/拒绝矩阵）、
  `internal/service/balancematch/match_newapi_test.go`（候选、证据、主机名不指纹）、
  `internal/httpapi/official_balance_newapi_match_test.go`（match → 应用 → 查询 → 读回）。

## 未执行

- 未对运行中的本地栈应用来源或触发查询：本票不写生产状态、不部署、不改服务。
  应用与读回由隔离 fixture（同一套 controller/host/transport/SQLite）证明：
  读数 `75000000` 原样回读，`unlimited_quota:true` 时报 `unlimited` 且无 `remaining`。
