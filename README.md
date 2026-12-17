<img align="right" src="./ex-badge.svg" alt="EX fork" width="76" />

# CPA-Manager-Plus-ex

[CPA 管理面板增强版](https://github.com/williamxhero/CPA-Manager-Plus-ex) 集中管理凭证、重试策略、请求记录和用量成本。遇到限流时，可以从「额度接入」查清哪个窗口耗尽，再到「请求监控」确认受影响的调用方。

[基础用法（中文）](README_CN.md) · [Core](https://github.com/williamxhero/CPA-Core-ex) · [用量服务](https://github.com/williamxhero/CPA-Usage-Keeper-ex) · [随附插件](providers/README.md)

## 从「额度接入」处理账号异常

| 看到的情况 | 可以怎么做 | 面板如何处理 |
| --- | --- | --- |
| Codex 曾报 429，额度已经恢复 | 查看该凭证的额度窗口和最后请求时间，必要时点「刷新额度」 | 当所有相关窗口的观测时间都晚于那次 429，且每个窗口都有余量时，旧请求不再触发「受限」和刷新建议。无需先发一笔成功请求。 |
| Codex 登录过期 | 在对应行或卡片点人像图标「重新认证」 | 核对账号后原位更新，保留原文件。登录到其他账号时不会覆盖当前凭证或添加另一条记录。认证成功和后续刷新失败会分别提示。 |
| Qwen 显示「控制台未登录」 | 使用已配置百炼 CLI 的 Windows 版 Manager，点「登录」，完成浏览器授权后再刷新 | 仅主动登录会打开浏览器，后台定时刷新保持静默。 |
| OpenCode Go 的 Core 模型目录暂时不可用 | 进入「添加凭证」，填写计划凭证并保存 | 可以先保存凭证，待目录恢复后再核对可用模型。 |

**如何判断是真的受限？** 如果 429 与窗口观测同时发生或更晚，窗口本身无法证明已经恢复。已耗尽的窗口会显示对应周期，当前冷却和人工停用仍然有效。详见 [Codex 额度恢复案例](docs/specs/stale-request-429-limited-handoff.zh-CN.md)。

完整模式下，关闭浏览器后 Manager Server 仍会按小时刷新凭证额度，并在可信的重置时间到达时复查。手动刷新可以复用正在执行的查询。刷新失败时保留上次成功结果，自动暂停只在 Core 确认相应额度恢复后解除。**人工停用需要管理员手动恢复**。

在 Codex 详情中还可以核对套餐、Credits 和额度窗口。手动刷新选中凭证时可以一并更新模型列表，失败时保留已知模型。后台额度轮询不会额外请求模型目录。主干已移除付费 API 余额面板和余额驱动的自动启停，升级不会清除旧暂停。

## 上游要求长时间等待时，如何提前换号

打开「配置面板」→「可视化编辑」→「网络配置」。以下设置针对瞬时故障，需要配合支持相应字段的 Core。

| 设置 | 什么时候调整 |
| --- | --- |
| 长 Retry-After 换号阈值（秒） | 默认 30 秒。上游要求等待 60 秒时，有其他可立即使用的凭证就直接切换。只有原凭证时仍等满 60 秒。设为 0 可关闭提前切换。 |
| 同凭证重试次数 | 决定瞬时失败后还试同一把密钥几次。设为 0 时首次失败就尝试换号。 |
| 同凭证重试冷却（秒） | 上游没有给出有效等待时间且冷却开启时才使用。有效的 `Retry-After` 不会和本地冷却叠加，切换凭证也不等这段时间。 |
| 请求重试轮次 | 控制扫完所有候选之后再试几轮。0 只试首轮，-1 允许持续重试可恢复的故障。 |

## 管理内部流式

从「配置面板」进入「内部流式」，可查看 Core 的有效策略，为接入覆盖 Auto 或 Off，并按上游模型名排除。全局 Off 可回退 Core 的优化。页面同时显示插件原有白名单、执行器已有聚合与其他上游路径统计。兼容性记录可按接入筛选，支持清除单条或全部，清除后在路线的下一笔正常请求中重新判定。在完整模式中，该页要求 Manager 管理员权限并使用已保存的 Core 连接。 [CPA #225](https://github.com/williamxhero/CPA/issues/225)

## 从一条请求查到调用方

1. 打开「请求监控」，按时间、API Key 和模型定位请求。展开「客户端」列的 IP 和 User-Agent 摘要，查看该请求记录的来源信息。
2. 切换到账号或 Key 视图，核对成功率、缓存用量、Token 构成和预计费用。需要比较多条请求时，可调整每页数量，支持的列表会将各自的设置保存到服务端。
3. 在用量分析中对照「模型消耗排行」「客户端 Key 消耗排行」和「凭证消耗排行」，判断费用增长集中在哪个模型、调用方或上游账号。

在「额度接入」内切换视图时，同一连接会保留搜索条件。切换连接或退出登录会清除原连接的筛选条件，旧连接的查询结果即使晚到，也不会覆盖新连接的数据。

## 选择运行模式

| 模式 | 适用场景 |
| --- | --- |
| CPAMP Lightweight Panel | 静态面板直连 Core，适合配置编辑和基本管理。 |
| CPAMP Full Mode | 面板配合 Manager Server，适合后台额度复查、请求监控、持久化用量与自动化管理。 |

演示站仅使用虚构数据。英文文档见 [Choosing A CPA Panel](apps/docs/en/guide/choosing-a-panel.md) 和 [Capability Matrix](apps/docs/en/reference/capability-matrix.md)。

> The CPA / CLIProxyAPI management panel demo is a preview. It is not a deployment or runtime mode.

<details>
<summary>维护、测试与本机部署</summary>

[Web 面板](apps/web) 和 [Manager Server](apps/manager-server) 独立构建。随附的 [OpenCode Go](providers/opencode-go) 和 [Qwen](providers/qwen) 是独立模块，统一发布前需核对源码来源与兼容版本。

```powershell
npm ci
npm run type-check
npm test
npm run build
Set-Location apps/manager-server
go test ./...
go build -o cpa-manager-plus.exe ./cmd/cpa-manager-plus
```

部分集成测试需指定带 SHA-256 和源码版本的 Core 验收产物。插件检查需指定兼容的 Core 与 Qwen 源码路径。Windows 原生运行 `npm run test:repo`，单独的 Bash 安装器测试在 Linux 或 macOS 上用 `npm run test:repo:installer` 执行。

Windows 本机部署前先构建服务和面板，按[部署说明](ops/windows/README.md)执行隔离试运行、备份和健康检查。替换失败会自动回退，并保留回执。

</details>

<details>
<summary>功能记录与相关议题</summary>

- Codex 额度恢复后的健康判定 · [CPA #207](https://github.com/williamxhero/CPA/issues/207)
- 重试设置与换号阈值 · [CPA #201](https://github.com/williamxhero/CPA/issues/201)、[CPA #206](https://github.com/williamxhero/CPA/issues/206)
- 请求监控列顺序和客户端摘要 · [CPA #185](https://github.com/williamxhero/CPA/issues/185)、[CPA #187](https://github.com/williamxhero/CPA/issues/187)、[CPA #188](https://github.com/williamxhero/CPA/issues/188)
- 插件单仓与统一发布 · [#5](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/5)、[#6](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/6)、[#134](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/134)
- 凭证、计划与身份管理 · [#8](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/8)、[#56](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/56)、[#88](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/88)
- 人工关闭与自动暂停分离 · [#13](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/13)、[#27](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/27)、[#66](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/66)、[#79](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/79)、[#82](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/82)、[#83](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/83)、[#84](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/84)
- 小时刷新、到点复查与凭证提前续期 · [CPA #58](https://github.com/williamxhero/CPA/issues/58)
- 安全门禁与受控恢复 · [#95](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/95)
- Keeper 实时接入与 EX 品牌 · [#7](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/7)、[#17](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/17)、[#86](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/86)
- 可回退部署与跨平台交付 · [#52](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/52)、[#62](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/62)、[#65](https://github.com/williamxhero/CPA-Manager-Plus-ex/issues/65)

</details>

Copyright 2026 Seakee. 原作者与许可信息见 [LICENSE](LICENSE)。
