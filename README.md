**简体中文** | [English](README.en.md)

# dsh-approval-auto

DeepSeek Harness（DSH）的自动审批插件：在审批瀑布中预判风险，让安全操作自动放行，把有风险的操作交给人工，并记录每一次审批。

> 当前版本 **1.0.5** · 完整版本记录见 [CHANGELOG.md](CHANGELOG.md) · 上游项目 [dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate)

## 项目由来

`dsh-approval-auto` 是 [moon09300731/dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate) `0.5.0` 的个人维护分支。上游提供了自动审批的基本框架；本分支针对 DSH 0.4 的接口变化做适配，并围绕日常使用补上了可靠性加固、更可控的判定模型、人工审批体验和完整审批记录。

- 这是个人维护分支，**不是 DeepSeek 官方插件**，也不代表上游作者发布。
- 原项目采用 MIT 许可证，原版权归原作者所有，详见 [LICENSE](LICENSE)。
- npm 包名与插件标识为 `dsh-approval-auto`；GitHub 仓库为 `Lartorias/dsh-approval-auto`（2026-12-28 由 `dsh-approval-gate-fork` 更名）。
- 用户数据目录保持 `~/.dsh/auto-approve/`，权限预设名保持 `auto-approve`，旧数据可继续使用。

## 支持的 DSH 版本

| 插件版本 | 支持的 DSH 版本 | 说明 |
| --- | --- | --- |
| 1.0.5 | 0.4.0-alpha.2、0.4.0-rc.1 | 当前版本；GitHub 仓库更名为 `Lartorias/dsh-approval-auto`，同步更新 npm 元数据与安装文档；无运行时功能改动 |
| 1.0.4 | 0.4.0-alpha.2、0.4.0-rc.1 | 大更新：规则、危险词与学习防护修复，安全策略开关，工具调用前内置守卫与可选解析引擎管理，干净退出与旧版 profile 清理；已在 DSH 0.4.0-alpha.2、0.4.0-rc.1 实测 |
| 1.0.3 | 0.4.0-alpha.2 | 适配 `timer` → `std:timer` 服务键迁移与其它权限预设下的审批记录；已在 DSH 0.4.0-alpha.2 实测 |
| 1.0.2 及以前（自 0.5.0-fork.1） | 0.4.0-alpha.1 | 使用旧的 `timer` 注入；在 DSH 0.4.0-alpha.2 上不会激活，请升级到 1.0.3 或 1.0.4 |

- 自 1.0.4 起，发布包 `package.json` 已声明 `engines.dsh: ^0.4.0-alpha.2`（SemVer 范围覆盖 `0.4.0-alpha.2` 及后续 `0.4.x`，低于 `0.5.0`），DSH 会在加载插件前按此校验；1.0.3 的 npm 包未包含该声明。
- 已在 `0.4.0-alpha.2` 与 `0.4.0-rc.1` 实测；其它 `0.4.x` 版本尚未逐一实测，更早的 DSH 版本未验证。升级 DSH 后若插件未激活，请先对照本表。

## 功能

### 自动审批

当会话使用「自动审批（Flash）」（`auto-approve`）权限预设时，插件挂在 DSH `approval/request` 审批瀑布最前，按以下顺序处理越界请求：

1. **本轮对话全部批准（可选）**：用户在本轮审批卡中显式选择后，本轮后续越界请求直接放行；受设置页「允许『本轮对话全部批准』」开关控制。
2. **危险词（DENY）**：普通词忽略大小写并合并连续空白，纯 ASCII 单词按词边界匹配（如 `format` 不再误伤 `information` / `formatter`）；以 `re:` 开头按正则匹配。预置词覆盖 Unix/PowerShell/cmd、git 强制操作、数据库/容器/远程发布与凭据等破坏性操作；命中即转人工，不调用模型。
3. **永久人工规则（`denyRules`）**：人工拒绝 `neutral` 操作后自动升级的规则，或手写的人工规则。它在危险词之后、白名单与 Flash 之前检查，不依赖模型输出的风险类别，命中即转人工；用户显式选择的本轮全批准除外。
4. **`danger-full-access` 强制人工（开关，默认开启）**：目标模式为 `danger-full-access` 的请求不再交给白名单、Flash 或学习机制，一律转人工确认；可在设置页「安全策略与功能开关」关闭。
5. **白名单**：默认仅放行文件编辑类工具（`apply_patch`、`edit`、`write`）的 `workspace-write`；也可以在设置页添加按工具、模式、风险类别、理由子串或精确哈希匹配的规则。宽规则仍受危险词、永久人工与强制人工策略约束。
6. **Flash 风险判定**：由所选判定模型输出 `SAFE` 自动放行，或输出 `RISKY:<类别>` 转人工。硬风险类别（删除、凭据、远程、系统、批量等）始终人工；`neutral` 类进入计数学习。
7. **学习与同类验证**：仅在开启学习且目标模式不是 `danger-full-access` 时生效；同一「工具|模式|类别」人工确认达到阈值（默认 3 次）后，相同理由（精确哈希）或经模型验证为同类的请求可自动放行并沉淀精确哈希规则。`danger-full-access` 不计数、不记录样本、不通过该机制自动放行；学习关闭时残留的计数与样本也不会再触发自动放行。人工拒绝会升级为永久人工规则。
8. **失败即转人工**：判定超时、调用失败、输出无法解析或被截断时重试一次，仍失败转人工；插件不会因为模型异常而自动放行。

判定请求只包含工具名、目标沙箱模式和 Agent 写的操作理由，不包含对话历史、命令参数或代码 diff。完整的安全边界见下文。

### 工具调用前守卫（真实参数）

除了审批瀑布以外，插件还在 DSH `ctx.tools.guard()` 注册了同步执行前的单调拒绝守卫，直接检查真实工具参数，不依赖 `auto-approve` 预设或模型理由：

- **Shell 命令（`pwsh` / `bash`）**：使用插件内置规则分析实际 `command` 与解析后的 `workdir`，**不依赖外部安全库或安全插件**。实时阻止 `git reset --hard`、`git clean` 强制清理、`git push --force/-f`、`rm -rf` 工作目录外/根/家目录/`.git`/敏感路径、`curl … | bash`、`powershell Remove-Item -Recurse -Force`、Windows `rd /s` / `del /f` / `format` / `diskpart` / `reg delete` / `vssadmin delete`、`dd of=`、关机重启、数据库/基础设施销毁类命令等，并把原因返回给 Agent。对顶层 `rm` 递归强制删除会解析目标路径，只放行明确位于工作目录内的非根、非 `.git`、非敏感目标；命令中出现 `.ssh`、`.aws`、`.env`、`.npmrc` 等敏感凭据路径一律拒绝。`git status`、`npm test` 等常规命令正常放行。
- **可选解析引擎（cc-safety-net）**：设置页「高级命令解析引擎（可选）」卡片提供**启用开关**、**下载引擎**、**更新引擎**与**卸载引擎**按钮，并显示安装/开关/加载状态与就近提示。引擎不随插件打包，默认关闭；首次「下载引擎」从 `registry.npmjs.org` 获取最新官方 `cc-safety-net` 包，校验 `sha1` / `sha512 integrity`，只解压 `package/` 下的普通文件到 `~/.dsh/auto-approve/engines/cc-safety-net/versions/<版本>/`，记录清单并自动启用（不会在后台自动更新）。已安装时再点「下载引擎」**不会重新下载**：已启用则提示「引擎已启用」，已安装但关闭则直接启用并提示；点「更新引擎」若已是最新版则提示「已经是最新版」，只有 registry 有新版本才替换并热重载。点「卸载引擎」会在卡片内显示确认提示，确认后删除已下载的引擎文件（`engines/cc-safety-net`）并**自动关闭引擎开关**，内置规则继续生效。所有引擎相关提示（开关、下载、更新、卸载结果）都显示在引擎卡片内。启用且加载成功后，`pwsh` / `bash` 会同时经过内置规则与 `cc-safety-net` 的 `checkCommand`，任一拒绝即阻止；关闭开关或未安装时继续使用内置规则；启用且已安装但加载失败时 shell 调用按失败关闭拒绝。
- **文件工具路径**：`read` / `read_image` / `write` / `edit` / `apply_patch` / `glob` / `grep` 会按目标路径检查（`apply_patch` 解析 `*** Add/Update/Delete File:` 与 `*** Move to:`）。阻止读写 `.env` / `.env.*`（`.env.example`、`.env.sample`、`.env.template` 除外）、`.ssh`、`.aws`、`.gnupg`、`.kube`、`.npmrc`、`.git-credentials`、`.netrc`、`id_rsa` 等私钥文件名、`.docker/config.json`、`.config/gh/hosts.yml`、`.config/gcloud` 等敏感凭据路径。
- **插件配置保护**：禁止通过工具或 shell 命令修改 `~/.dsh/auto-approve` 配置目录；文件工具写入该目录会被拒绝，读取允许。
- **失败关闭**：已知受守卫工具的参数缺失/无法解析、工作目录无法解析，或命令分析器抛错时直接拒绝该次调用，而不是放行。
- **开关**：设置页「工具调用前守卫（真实参数）」默认开启，热更新生效；关闭后不再执行上述真实参数检查，仅保留审批瀑布逻辑。
- **边界**：它不是沙箱，只覆盖上述工具；不检查 `cua_run_code`、MCP 工具、未列出的自定义工具或其他命令执行通道；`glob` / `grep` 只检查 `path` 参数，不解析 pattern 最终匹配到的敏感文件；内置 shell 分析基于字符串/顶层 token 规则，不实现完整 shell 语法解析（变量展开、命令替换、混淆编码、`bash -c` 内动态拼接等可能绕过），不是确定性隔离。可选的 `cc-safety-net` 引擎带来更完整的语法树分析，但仍继承其自身的残余风险；下载/更新需要联网访问 npm registry，离线环境下无法下载或更新，但不影响内置规则运行。

### 判定模型与推理档位

- 设置页「自动审批」中可以选择判定模型：默认跟随 DSH 全局默认模型，也可以从当前模型目录中按提供方选择任意可用模型。修改只影响之后的自动审批判定，不会改变你的对话默认模型。
- 「推理档位」下拉框列出所选模型实际公布的档位（如 `low`、`medium`、`high`）以及「跟随模型默认档位」。切换模型时自动重置为跟随模型默认。
- 选择非 `off` 的思考档位时，判定请求不再限制为 256 tokens，以便同时容纳思考与最终结论；仍会检查输出是否因长度截断，截断按失败重试后转人工。
- 如果模型不可用或判定失败，会按 fail-safe 路径转人工。

### 人工审批与本轮全批准

- 在自动审批预设下，等待人工的越界审批卡提供三个选项：**拒绝 / 本轮对话全部批准 / 允许一次**。
- 「本轮对话全部批准」只在当前请求获批后生效；本轮后续越界请求直接放行，不再调用模型或弹窗，即使它原本会命中危险词、硬风险类别或处于 `danger-full-access` 强制人工模式。
- 该授权只作用于当前一轮：本轮结束（`turn/end`）、点击提示条上的「恢复逐次审批」、插件重载或 DSH 重启后即失效。授权只保存在宿主内存中，不写入磁盘或浏览器存储。
- 其它权限预设下不提供「本轮对话全部批准」；原生审批流程保持不变。
- 设置页「允许『本轮对话全部批准』」开关默认开启；关闭后审批卡只保留「拒绝 / 允许一次」，已启用或待启用的授权立即失效，`turn-grant` 接口也拒绝新的授权（当前请求仍可按「允许一次 / 拒绝」结算）。

### 审批记录

- 会话页的「审批」视图展示本会话的审批记录（最新在上），包括自动放行与人工审批。
- 即使没有选择自动审批预设，只要会话使用会询问用户的其它预设（如「只读」「工作区写入」），插件也会旁路记录：等待人工 → 人工通过 / 人工拒绝 / 未放行；不会调用判定模型、不影响审批结果，也不计入学习次数。`danger-full-access` 等 `approval: never` 的预设不会产生审批请求，因此没有审批记录。
- 自动放行且理由中识别出文本文件路径时，会保存改动前快照（单文件 ≤256KB、每次审批最多 5 个文件），在审批记录里可查看 diff。
- 「请求 AI 恢复」会向当前对话发送恢复指令，由 AI 先对比快照与当前文件再处理；它是请求 AI 协助恢复，不是确定性自动回滚。恢复请求有幂等与并发保护。
- 输入框上方的状态条显示等待人工、审批结果或本轮全批准状态，并可在本轮全批准生效时点击「恢复逐次审批」。

### 设置、数据与干净退出

- 设置页「自动审批」分区可管理：判定模型与推理档位；安全策略与功能开关（`danger-full-access 必须人工`、`允许「本轮对话全部批准」`、`启用学习与同类自动放行`、`工具调用前守卫（真实参数）`）；**高级命令解析引擎（可选）**（`启用 cc-safety-net 解析引擎`、`下载引擎`、`更新引擎`、`卸载引擎`、安装/加载状态与就近反馈）；危险词；白名单与永久人工规则；确认阈值 N；Flash 判定超时。开关卡片内会显示最近一次保存结果，失败时不再静默回弹。
- 旧版配置（1.0.3 及以前）载入时自动迁移：仅含 `mode=workspace-write` 的旧默认宽白名单替换为文件编辑类工具白名单；旧版预置危险词表替换为新词表并保留用户自定义词；自定义规则不受影响。迁移结果会在下一次通过设置页保存时写回 `allowlist.json`。
- `auto-approve` 权限预设由插件包内的 bundle patch 在启动组合时提供（`sandbox: workspace-write`、`approval: ask`，显示名「自动审批（Flash）」）；插件运行时不改写 profile 配置，禁用或卸载时该层随 bundle 移除。
- 数据保存在 `~/.dsh/auto-approve/`：`allowlist.json`（规则与判定模型配置）、`learning.json`（学习状态）、`reverts.json`（恢复请求记录）、`audit.log`、`events.jsonl`（审批记录）和 `snapshots/`（diff 快照）。禁用或卸载不删除这些数据。
- **禁用/卸载的退出清理**：bundle 层提供的预设随插件层一起移除；Host 释放 `tools.guard`、`approval/request` 与 `session/event` 监听及全部 HTTP 路由，清空本轮授权/等待状态与运行时引擎，并中止进行中的引擎下载；Client 清理样式、监听器与轮询/提示定时器。旧版写入 profile 的 `auto-approve` 预设也会清理：如果整个 permission 条目就是旧版默认模板（read-only / workspace-write / danger-full-access，可带 `defaultPreset`），整条移除，让 DSH 基础默认和当前 bundle patch 正常接管；如果用户在该条目中加了自定义预设，则只移除旧 `auto-approve` 块，并把指向它的 `defaultPreset` 回退为 `workspace-write`（没有该预设时删除该字段）。自定义过的预设不动，清理前 profile 备份到数据目录。`~/.dsh/auto-approve/` 下的配置/学习/审计/快照及已下载引擎属于保留的用户数据（不自动删除，可用设置页「卸载引擎」删除引擎文件）。
- 配置与学习 JSON 使用临时文件 + 原子替换写入并保留 `.bak`；主文件损坏时优先从 `.bak` 恢复，无可用备份时保留原文件与 `.corrupt-*` 副本并进入只读保护，不会用默认值覆盖。

## 安装

### 从 npm 安装（推荐）

```sh
dsh plugin --profile desktop add dsh-approval-auto@1.0.5
```

把 `desktop` 换成实际使用的 profile。省略 `@1.0.5` 会安装 registry 上的 `latest`；对外复现环境建议锁定版本。

> 如果 npm registry 尚未出现 `1.0.5`（发布需要 npm 的网页 2FA 认证），请先使用下方「从 GitHub 安装（备选）」中的 `v1.0.5` 标签；上架后本节命令即可直接使用。

若此前装过上游 `dsh-approval-gate`，先移除旧包，避免同一审批瀑布上存在多个门控实现：

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

启用后，预设由插件包自动提供，无需手动编辑 profile 的 `cordis.patch.yml`。已存在的会话若权限仍是 `workspace-write`，需要切换到自动审批预设：

```text
/permission auto-approve
```

### 从 GitHub 安装（备选）

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-auto#v1.0.5
```

`#v1.0.5` 用于锁定已验证版本；`main` 分支跟随开发，不建议直接作为稳定版本的安装来源。

### 升级

```sh
dsh plugin --profile desktop add dsh-approval-auto@<版本>
```

或继续使用 GitHub 固定标签：

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-auto#<新标签>
```

升级后如提示需要重新加载，按提示操作或重启 DSH。旧会话若未采用新预设，可能需要再次执行 `/permission auto-approve`。完整版本变化见 [CHANGELOG.md](CHANGELOG.md)。

> 从本地目录或旧版升级后，请确认重新加载插件：1.0.4 新增的开关与工具守卫需要新版 Host 才能识别，只刷新客户端页面会出现「按钮可见但点击不生效」的假象；开关卡片内会直接显示保存错误。

### 本地开发安装

克隆仓库后可以直接安装克隆目录：

```sh
dsh plugin --profile desktop add "<克隆仓库的绝对路径>"
```

本地目录以 `link:` 方式记录在 profile 中，适合开发调试，路径不可移动或删除。对外分发与可复现安装请使用 npm 精确版本或 GitHub 固定标签。

## 权限预设与审批行为

| 权限预设 | 沙箱 | 审批策略 | 插件行为 |
| --- | --- | --- | --- |
| `auto-approve`（自动审批（Flash）） | `workspace-write` | `ask` | 危险词 / 永久人工 / `danger-full-access` 强制人工（默认开）/ 白名单 / Flash / 学习；需要人工时提供三选项（可关闭本轮全批准）；记录全部自动与人工结果 |
| `read-only`（只读） | `read-only` | `ask` | 原生人工审批；插件只旁路记录审批结果 |
| `workspace-write`（工作区写入） | `workspace-write` | `ask` | 原生人工审批；插件只旁路记录审批结果 |
| `danger-full-access`（完全访问） | `danger-full-access` | `never` | 不产生审批请求，因此无审批记录 |

> 实际可选预设名称与行为以你当前 profile 的 DSH 配置为准。

## 安全边界

- Flash 判定只看工具名、目标沙箱模式和 Agent 自己写的操作理由（justification），看不到真实命令参数或 diff，也不携带对话历史。
- 工具调用前守卫查看真实参数并同步拒绝，但仍不是沙箱：它只覆盖 `pwsh` / `bash` 与 `read` / `read_image` / `write` / `edit` / `apply_patch` / `glob` / `grep`；不覆盖 `cua_run_code`、MCP 工具、自定义工具和其它执行通道，也不能替代操作系统权限、网络出站限制或人工复核。`glob` / `grep` 仅检查 `path` 参数，不解析 pattern 实际匹配到的文件。关闭该开关后，工具调用不再经过这层硬检查。
- 内置 shell 命令分析仍是对命令文本的启发式规则，不具备完整 shell 解析器能力（变量/命令替换、编码混淆、嵌套解释器动态命令等可能绕过），路径检查基于规范化路径字符串，不跟随符号链接真实目标，也不检查文件内容。
- 可选的 `cc-safety-net` 引擎由设置页手动下载/更新，插件不会在后台自动联网；下载来源限定为 `registry.npmjs.org` 并校验哈希，但仍应把引擎本身视为第三方代码（MIT）。启用引擎不代表绝对安全，仍需结合实际命令与人工判断。
- 硬风险类别依赖模型对理由的分类能力；危险词表、永久人工规则、白名单和 `danger-full-access 必须人工` 开关由你维护。危险词匹配已做词边界/上下文收窄，但仍是对理由文本的启发式匹配，不构成对恶意命令或提示注入的确定性隔离。
- `danger-full-access 必须人工` 默认开启：开启时，`danger-full-access` 请求在白名单、Flash 与学习机制之前就转人工（危险词与永久人工规则仍先记录）。关闭后，该类请求才可能按白名单 / Flash（若判 `SAFE`）/ 非学习路径自动放行；学习机制始终不会自动放行 `danger-full-access`。该开关不替代对真实命令风险的判断。
- 判定超时、异常、输出无法解析或截断时，会按失败重试一次后转人工，不会因判定失败而自动放行。但模型仍可能把危险操作误判为安全，请谨慎维护规则与模型选择。
- 「本轮对话全部批准」会跳过本轮后续所有越界审批（包括危险词、永久人工规则、`danger-full-access` 强制人工、Flash 与硬风险类别判断），请只在信任当前任务时使用；本轮结束、重载或重启后失效，也可用设置开关完全关闭该功能。
- 插件只能记录进入 DSH 审批流程的请求；使用 `approval: never` 的预设（如 `danger-full-access`）时，相关操作不会出现在审批记录中。

## 测试

```sh
npm test
```

测试使用临时 `DSH_HOME` 与模拟 Cordis 上下文，不访问真实模型、不改动本机审批数据。共十二组：7 项回归、配置损坏与备份恢复（4 种场景）、加固测试（严格解析反例、推理与截断、Windows 中文路径、规则护栏、哈希学习、恢复幂等与并发、事件分页）、本轮全批准测试、干净退出测试（bundle 层预设、运行时不写 profile、旧版清理与 `defaultPreset` 回退、备份）、运行时干净退出测试（Host 守卫/监听器/路由释放、Client 定时器与样式清理、profile 残留清理）、模型选择测试、推理档位测试、全部审批记录测试（`std:timer` 兼容注入、非自动审批预设下的人工审批记录与事件 API 可见性）、规则与开关测试（词边界/正则危险词、旧默认迁移、永久人工优先级、`danger-full-access` 强制人工、学习开关与危险模式学习禁用、本轮全批准开关）、工具调用前守卫测试（真实 shell 命令分析、敏感路径读写、插件配置保护、参数失败关闭、`toolGuardEnabled` 热更新）、可选解析引擎测试（模拟 npm registry 下载/更新/卸载、已启用与最新版提示、sha1/sha512 integrity 校验、tar 路径安全、引擎开关热切换、叠加拒绝与退出中止下载）。

## 版本记录与许可证

- 当前版本：**1.0.5**。完整历史见 [CHANGELOG.md](CHANGELOG.md)。
- 许可证：MIT；原项目版权归 `moon09300731` 所有，详见 [LICENSE](LICENSE)。
