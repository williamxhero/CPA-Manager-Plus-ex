<img align="right" src="./ex-badge.svg" alt="EX fork" width="76" />

# CPAMP-EX 主要能力

## 开始使用

Manager 提供 CPA 配置和额度接入管理；`apps/web` 是面板，`apps/manager-server` 是服务，`providers` 保存纳入统一发布的插件源码。

- 上游使用说明：[README-source.md](README-source.md)。
- 插件来源及构建边界：[providers/README.md](providers/README.md)。
- 关掉浏览器也会定期刷新凭证额度；可信重置时间到点会额外复查受影响的接入，手动刷新可以共用正在执行的查询。只有 Core 能根据新证据解除自动暂停，手动停用仍须由管理员解除。
- 在「额度接入」的 Codex 凭证行，选人像图标「重新认证」可更新这条已有凭证；浏览器登录了其他账号时不会覆盖它，也不会把其他账号添加到列表。只想查询额度时，用单独的「刷新额度」按钮。

```powershell
npm ci
npm run type-check
npm test
npm run build
Set-Location apps/manager-server
go test ./...
go build -o cpa-manager-plus.exe ./cmd/cpa-manager-plus
```

部分服务集成测试需要指定带 SHA-256 和源码版本的 Core 验收产物；运行条件见对应测试及发布脚本。插件检查需要显式提供兼容 Core 与 Qwen 源码路径。

本项目部署到本机 Windows。构建候选产物后使用 `ops/windows/deploy-cpamp.ps1`，保留部署回执；脚本在健康检查失败时自动回退。

## Documentation and product modes

CPA / CLIProxyAPI management panel. The upstream documentation now lives at [cpamp-hq/docs](https://github.com/cpamp-hq/docs). This fork retains its local guides for EX-specific deployment and provider behavior; the legacy Pages workflow follows the upstream static redirects.

- [Choosing A CPA Panel](apps/docs/en/guide/choosing-a-panel.md)
- [Capability Matrix](apps/docs/en/reference/capability-matrix.md)
- [中文文档](apps/docs/guide/choosing-a-panel.md)

| Mode | Purpose |
| --- | --- |
| CPAMP Lightweight Panel | Static panel connected to CPA Core. |
| CPAMP Full Mode | Panel plus Manager Server for persistent management and automation. |

The demo previews the interface with fictional data. It is not a deployment or runtime mode.

Copyright 2026 Seakee. Original license and attribution are retained in [LICENSE](LICENSE).

## Fork 功能记录

本页只列相对上游 seakee/CPA-Manager-Plus 的主要功能。上游面板适合管理 CPA 配置，但插件、凭证、配额和长期运营数据分散在不同工具里；本 fork 把它们收进同一条可验证的管理链路。

- **插件单仓与统一发布**：上游面板与插件源码分开，升级时容易出现版本和构建边界不一致。本 fork 将 OpenCode Go、Qwen 及 bailian-quota CLI 收入 providers/，由同一仓库构建，并用导入边界与 CI 约束来源和发布结果。对应 [issue #5](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/5)、[#6](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/6) 和 [#134](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/134)。
- **凭证、计划与身份管理**：上游缺少面向插件计划凭证的统一编辑入口，别名、掩码和宿主身份也难以保持一致。本 fork 提供统一的 /plan-credentials、Provider key 别名、插件凭证表单和受保护的凭证策略，让保存、展示、刷新都绑定到选定的真实凭证；同时修复别名修改不生效、凭证表单布局和保存回滚误报。对应 [issue #8](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/8)、[#56](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/56) 和 [#88](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/88)。
- **凭证额度与 Credits**：继续查看 Codex Credits、Codex 额度窗口和 Qwen 月度窗口；可信重置到点仍会复查。付费 API 接入的余额查询、登记、定时刷新及基于余额的自动启停已移除。历史记录和数据库结构保留；升级不会解除既有 Core 暂停。
- **请求、成本与排行分析**：上游的请求信息难以支撑长期成本核算和跨维度比较。本 fork 将请求历史、双成本、时间窗口、Provider/凭证/Key/渠道维度和排行统一到持久化分析中，保留可追溯的价格快照。
- **人工关闭与自动暂停分离**：上游共用 disabled 状态，额度保护可能覆盖人工意图，重启或回退还可能错误放行。本 fork 保存独立自动暂停、真实 Core 门禁、协调状态和统一 UI 展示，凭证额度耗尽时自动保护，可信额度恢复时仅解除自身暂停；人工停用不会被自动解除。对应 [issue #13](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/13)、[#27](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/27)、[#66](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/66)、[#79](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/79)、[#82](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/82)、[#83](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/83) 和 [#84](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/84)。
- **小时刷新、到点复查与凭证提前续期**：可靠来源的自动检查不会跳过手动停用的接入。复查失败保留上次成功结果和已确认的暂停；凭证网络故障与明确需要重新登录分别显示。对应父项目 [#58](https://github.com/williamxhero/CPA/issues/58)。
- **安全门禁与受控恢复**：上游缺少对凭证迁移和配额恢复的统一门禁。本 fork 在管理端加入资源能力、身份围栏、凭证证据和恢复状态，先验证来源与主体，再允许刷新、自动启停或恢复动作。凭证的自动启停恒定开启、不再提供关闭入口；耗尽与冷却窗口在额度接入页的可用状态标签上带暂停符号，升级时把历史关闭记录回填为参与并让旧代次操作失效。完整本机验收见 [issue #95](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/95)。
- **付费接入余额分支**：官方余额查询、网页登记、余额面板和余额驱动的自动启停保留在 [`topup-provier-balance`](https://github.com/williamxhero/CPA-Manager-Plus-ex/tree/topup-provier-balance)，主干不再提供这些功能。主干继续提供凭证额度复查与保护。
- **Keeper 实时接入与 EX 品牌**：上游无法在 Keeper 订阅期间同时兼容 HTTP 采集，采集器断线后也可能长期停在无效的 HTTP 空拉路径，且没有清晰区分本 fork 的发布物。本 fork 保留订阅与 HTTP 双通道用量接入、自动重连和 EX 资产标识。对应 [issue #7](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/7)、[#17](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/17) 和 [#86](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/86)。
- **可回退部署与跨平台交付**：上游升级面板、Core 和插件时缺少统一的自动回退、Linux 无感部署与配置迁移入口，失败容易留下半升级状态。本 fork 提供独立部署脚本、失败自动回退、本机/远端配置同步和完整链路验收。对应 [issue #52](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/52)、[#62](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/62) 和 [#65](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/65)。

本页不替代上游使用文档；部署、配置和完整 API 说明仍以仓库其他文档为准。

> 完成 issue 归档更新时间：2026-11-09 08:34:40 SGT（UTC+08:00）。已列入上述条目的 issue 后续不再重复归档。

`npm run test:repo` uses the current platform’s Node.js and local `npm ci` dependencies; it does not launch WSL or Bash on Windows. The Bash installer’s own integration suite asserts POSIX file permissions, symlinks and process ownership. It remains part of `test:repo` on POSIX and is required by Linux CI. To run that suite alone, use `npm run test:repo:installer` on Linux/macOS. Windows reports this platform exclusion explicitly. Native control-script tests continue to run separately in the existing CI matrix.
