[简体中文](README.md) | **English**

# dsh-approval-auto

Auto-approval plugin for DeepSeek Harness (DSH): it judges risk in the approval waterfall, auto-approves safe operations, sends risky ones to a human, and records every approval decision.

> Current version **1.0.5** · Full release history in [CHANGELOG.en.md](CHANGELOG.en.md) · Upstream project [dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate)

## Origin

`dsh-approval-auto` is a personal maintenance fork of [moon09300731/dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate) `0.5.0`. The upstream project provides the basic auto-approval framework; this fork adapts it to DSH 0.4 API changes and adds hardening, more controllable judge models, a better human approval experience, and complete approval history.

- Personal fork — **not an official DeepSeek plugin**, nor a release by the upstream author.
- Original project is MIT-licensed; original copyright remains with its author — see [LICENSE](LICENSE).
- npm package / plugin identifier: `dsh-approval-auto`; GitHub repository is `Lartorias/dsh-approval-auto` (renamed from `dsh-approval-gate-fork` on 2026-12-28).
- User data remains under `~/.dsh/auto-approve/`, and the permission preset name remains `auto-approve`; existing data stays usable.

## Supported DSH versions

| Plugin version | Supported DSH version | Notes |
| --- | --- | --- |
| 1.0.5 | 0.4.0-alpha.2, 0.4.0-rc.1 | Current release; GitHub repository renamed to `Lartorias/dsh-approval-auto`, with npm metadata and install docs updated; no runtime feature changes |
| 1.0.4 | 0.4.0-alpha.2, 0.4.0-rc.1 | Major update: rule/danger-keyword/learning safeguards, safety-policy switches, built-in pre-execution tool guard and optional parser-engine management, clean exit and legacy profile cleanup; verified on DSH 0.4.0-alpha.2 and 0.4.0-rc.1 |
| 1.0.3 | 0.4.0-alpha.2 | Adapts the `timer` → `std:timer` service-key migration and records manual approvals under other permission presets; verified on DSH 0.4.0-alpha.2 |
| 1.0.2 and earlier (since 0.5.0-fork.1) | 0.4.0-alpha.1 | Injects the old `timer` service; does not activate on DSH 0.4.0-alpha.2 — upgrade to 1.0.3 or 1.0.4 |

- Since 1.0.4 the published package's `package.json` declares `engines.dsh: ^0.4.0-alpha.2` (a SemVer range covering `0.4.0-alpha.2` and later `0.4.x` releases below `0.5.0`), which DSH checks before loading the plugin; the npm 1.0.3 package did not include this declaration.
- Verified on `0.4.0-alpha.2` and `0.4.0-rc.1`; other `0.4.x` versions have not been individually tested, and earlier DSH versions are unverified. If the plugin is inactive after a DSH upgrade, check this table first.

## Features

### Auto-approval

When a session uses the auto-approve (Flash) permission preset (`auto-approve`), the plugin hooks the front of DSH's `approval/request` waterfall and processes escalation requests in this order:

1. **Approve all for this turn (optional)** — after the user explicitly chooses it on a pending approval card, later escalation requests in that turn are allowed directly; controlled by the **允许「本轮对话全部批准」** switch in Settings.
2. **Danger keywords (DENY)** — plain keywords are matched case-insensitively with collapsed whitespace; single ASCII words use word boundaries (so `format` no longer hits `information` or `formatter`), and entries starting with `re:` are regular expressions. Defaults cover destructive Unix/PowerShell/cmd/git commands, database/container/remote publishing, and credential operations; a hit goes straight to a human without calling a model.
3. **Permanent-human rules (`denyRules`)** — rules auto-upgraded after the user rejected a `neutral` operation, or hand-written rules. Checked after danger keywords and before allow rules and Flash, without depending on the model's risk category; a hit always goes to a human (except an explicitly chosen turn-wide grant).
4. **`danger-full-access` requires human (switch, on by default)** — requests targeting `danger-full-access` bypass allow rules, Flash and learning and always go to human confirmation; disable it in **Settings → 安全策略与功能开关 (Safety policies and feature switches)**.
5. **Allow rules** — defaults cover only file-edit tools (`apply_patch`, `edit`, `write`) with `workspace-write`; Settings lets you add rules matching tool, mode, risk category, justification substring, or exact hash. Broad rules are still subject to the three layers above.
6. **Flash risk judgment** — the selected judge model replies `SAFE` for auto-approval or `RISKY:<category>` for a human. Hard-risk categories (deletion, credentials, remote, system, bulk, etc.) always go to a human; `neutral` enters counted learning.
7. **Learning and similarity checks** — only when learning is enabled and the target mode is not `danger-full-access`. After the same tool/mode/category has been confirmed by a human N times (default 3), requests with the identical justification (exact hash) or judged similar by Flash may be auto-approved and saved as exact-hash allow rules. `danger-full-access` never counts, samples, or auto-approves through learning; disabling learning stops stale threshold state from auto-approving. A human rejection becomes a permanent human rule.
8. **Fail safe** — judge timeout, call failure, unparseable output, or truncation is retried once and then sent to a human; a failing judge never causes auto-approval.

A judge request contains only the tool name, target sandbox mode, and the rationale written by the agent — no conversation history, command arguments, or code diffs. See the security boundary below.

### Pre-execution tool guard (real arguments)

Besides the approval waterfall, the plugin registers a synchronous monotonic deny guard with DSH `ctx.tools.guard()`. It inspects real tool arguments before execution and does not depend on the `auto-approve` preset or on model rationale:

- **Shell commands (`pwsh` / `bash`)**: the actual `command` and resolved `workdir` are analyzed by the plugin's own built-in rules, with **no dependency on any external safety library or safety plugin**. It blocks `git reset --hard`, forced `git clean`, `git push --force/-f`, `rm -rf` targeting outside the working directory / root / home / `.git` / sensitive paths, `curl … | bash`, PowerShell `Remove-Item -Recurse -Force`, Windows `rd /s` / `del /f` / `format` / `diskpart` / `reg delete` / `vssadmin delete`, `dd of=`, shutdown/reboot, and database/infra destroy commands, returning the reason to the agent. Top-level recursive-force `rm` targets are resolved and only explicit targets inside the working directory that are not root, `.git`, or sensitive paths are allowed; commands mentioning `.ssh`, `.aws`, `.env`, `.npmrc` and similar credential paths are denied. Routine `git status` and `npm test` pass.
- **Optional parser engine (cc-safety-net)**: the **高级命令解析引擎（可选）** card in Settings provides an **enable switch**, **下载引擎 (download)**, **更新引擎 (update)** and **卸载引擎 (uninstall)** buttons, plus installed/switch/loaded status and nearby inline prompts. The engine is not shipped with the plugin and is disabled by default. The first Download fetches the latest official `cc-safety-net` package from `registry.npmjs.org`, verifies `sha1` / `sha512 integrity`, extracts only regular `package/` files into `~/.dsh/auto-approve/engines/cc-safety-net/versions/<version>/`, writes a manifest, and enables the switch (there is no background auto-update). If already installed, clicking Download **does not download again**: if enabled it says "engine already enabled"; if installed but disabled it enables the existing engine and says so. Clicking Update when already on the latest version says "already the latest"; only a newer registry version is replaced and hot-reloaded. Clicking Uninstall shows an inline confirmation in the card; confirming deletes the downloaded engine files (`engines/cc-safety-net`) and **automatically turns the engine switch off**, while built-in rules keep working. All engine feedback (switch/download/update/uninstall) is shown inside the engine card. When enabled and loaded, `pwsh` / `bash` commands are checked by both built-in rules and `cc-safety-net`'s `checkCommand`; either denial blocks. When disabled or not installed, built-in rules remain in use; when enabled and installed but loading fails, shell calls fail closed.
- **File-tool paths**: `read` / `read_image` / `write` / `edit` / `apply_patch` / `glob` / `grep` are checked by target path (`apply_patch` parses `*** Add/Update/Delete File:` and `*** Move to:`). Access to `.env` / `.env.*` (except `.env.example`, `.env.sample`, `.env.template`), `.ssh`, `.aws`, `.gnupg`, `.kube`, `.npmrc`, `.git-credentials`, `.netrc`, `id_rsa` and similar private-key names, `.docker/config.json`, `.config/gh/hosts.yml`, and `.config/gcloud` is blocked.
- **Plugin config protection**: tools and shell commands may not modify the `~/.dsh/auto-approve` configuration directory; file-tool writes there are denied, reads are allowed.
- **Fail closed**: for guarded tools, missing/unparseable arguments, an unparseable working directory, or a throwing command analyzer rejects that call instead of allowing it.
- **Switch**: **工具调用前守卫（真实参数）** in Settings is on by default and hot-reloads; when off, only the approval waterfall applies.
- **Limits**: this is not a sandbox and covers only the tools above. It does not inspect `cua_run_code`, MCP tools, unlisted custom tools, or other command channels; `glob` / `grep` only check their `path` argument, not which sensitive files the pattern would eventually match; built-in shell analysis works on command text and top-level tokens rather than a full shell parser (variable expansion, command substitution, encoded/obfuscated commands, and dynamic commands inside `bash -c` can bypass it). The optional `cc-safety-net` engine adds full syntax-tree analysis but inherits its own residual risks; download/update requires an internet connection to the npm registry and fails offline without affecting built-in rules.

### Judge model and reasoning effort

- In **Settings → 自动审批 (Auto-approval)** you can choose the judge model: follow DSH's global default, or pick any available model grouped by provider from the current model catalog. Changes affect only later auto-approval judgments, never your conversation's default model.
- The **Reasoning effort** dropdown lists the tiers actually advertised by the selected model (e.g. `low`, `medium`, `high`) plus **Follow model default**. Switching models resets it to follow-model-default.
- With an explicit non-`off` thinking tier, the judge output is no longer capped at 256 tokens, so both reasoning and final verdict fit. Truncated output is still treated as failure: retry once, then human.
- If the model is unavailable or the judge fails, the fail-safe path falls back to a human.

### Human approvals and "approve all for this turn"

- Under the auto-approve preset, a pending escalation approval card offers three choices: **Reject / Approve all for this turn / Allow once**.
- "Approve all for this turn" activates only after the current request is allowed; every later escalation in that turn is auto-approved without a model call or popup, even if it would have matched danger keywords, a hard-risk category, or the `danger-full-access` human-policy mode.
- The grant applies only to the current turn: it expires on `turn/end`, when you click **恢复逐次审批** (Restore per-request approval) in the notice bar, or when the plugin reloads / DSH restarts. It lives only in host memory — not on disk, not in browser storage.
- Other permission presets never get "Approve all for this turn"; their native approval flow is unchanged.
- The **允许「本轮对话全部批准」** switch in Settings is on by default. When off, the approval card only offers **Reject / Allow once**, any active or arming grant is cleared immediately, and the `turn-grant` API rejects new grants (the current pending request can still be settled with Reject / Allow once).

### Approval history

- The **审批 (Approval)** view on a session page lists that session's approval records, newest first, including auto approvals and human decisions.
- Even without the auto-approve preset, other presets that ask the user (e.g. read-only, workspace-write) are recorded via side observation: waiting → approved / rejected / not allowed (closed). The plugin does not call the judge model, does not change the outcome, and does not affect learning counters. Presets with `approval: never` such as `danger-full-access` raise no approval request and therefore have no approval record.
- When an auto-approved request mentions recognizable text files in its justification, the plugin saves pre-change snapshots (max 256 KB per file, at most 5 files per approval) and shows their diffs in the approval history.
- **请求 AI 恢复 (Ask AI to restore)** sends a restore instruction to the conversation and asks the AI to compare snapshots with the current files first. It is an AI-assisted restore request, not a deterministic rollback. Restore requests are idempotent with concurrency protection.
- The status bar above the composer shows pending approvals, outcomes, or an active turn-wide grant, with a button to restore per-request approval.

### Settings, data, and clean exit

- **Settings → 自动审批 (Auto-approval)** manages the judge model and reasoning effort; safety switches (`danger-full-access 必须人工`, `允许「本轮对话全部批准」`, `启用学习与同类自动放行`, `工具调用前守卫（真实参数）`); the **高级命令解析引擎（可选）** card (`启用 cc-safety-net 解析引擎`, download/update/uninstall buttons, install/load status and nearby feedback); danger keywords; allow rules / permanent-human rules; confirmation threshold N; and Flash judge timeout. The switch card shows the latest save result inline, so failures no longer silently flip back.
- Legacy 1.0.3-and-earlier configs migrate on load: the old default broad `mode=workspace-write` allow rule is replaced by file-edit-tool rules, the old preset danger keyword list is replaced by the new list while preserving custom entries, and custom rules are untouched. Migration results are written back to `allowlist.json` on the next Settings save.
- The `auto-approve` permission preset is provided by the package's bundle patch at DSH startup composition (`sandbox: workspace-write`, `approval: ask`, display name 自动审批（Flash）). The plugin does not rewrite your profile configuration at runtime; disabling or uninstalling removes that layer with the bundle.
- Data lives in `~/.dsh/auto-approve/`: `allowlist.json` (rules and judge model config), `learning.json` (learning state), `reverts.json` (restore requests), `audit.log`, `events.jsonl` (approval records), and `snapshots/` (diff snapshots). Disabling or uninstalling does not delete this data.
- **Clean exit on disable/uninstall**: the bundle-layer preset is removed together with the plugin layer; the Host releases `tools.guard`, `approval/request` and `session/event` listeners, and all HTTP routes; it clears turn grants/pending state and runtime engine state and aborts in-flight engine downloads; the Client removes its style, listeners, and polling/feedback timers. Legacy profile blocks written by old versions are cleaned too: if the whole `permission` entry is the legacy default template (read-only / workspace-write / danger-full-access, optionally with `defaultPreset`), the whole entry is removed so DSH's base defaults and the bundle patch take over again; if the entry contains user-customized presets, only the legacy `auto-approve` block is removed and a `defaultPreset` pointing to it falls back to `workspace-write` (or the field is removed when absent). User-customized presets are left untouched and the profile is backed up under the data dir before cleanup. Files under `~/.dsh/auto-approve/` (config, learning, audit, snapshots, downloaded engine) are retained user data, not auto-deleted; use the Settings **卸载引擎** button to remove engine files.
- Config and learning JSON files are written atomically via temp file + replace with a `.bak` copy. A damaged main file is recovered from `.bak` first; if no usable backup exists, the original is kept with a `.corrupt-*` copy and the store becomes read-only — defaults never overwrite it.

## Install

### From npm (recommended)

```sh
dsh plugin --profile desktop add dsh-approval-auto@1.0.5
```

Replace `desktop` with your profile name. Omitting `@1.0.5` installs the registry `latest`; pin an exact version for reproducible environments.

> If `1.0.5` is not yet visible on the npm registry (publishing requires npm web 2FA authentication), install from the `v1.0.5` tag in "From GitHub (alternative)" below first; this command works as soon as the release is published.

If the upstream `dsh-approval-gate` bundle is installed, remove it first so only one approval gate is mounted:

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

Once enabled, the preset is supplied by the package automatically; no manual edit of the profile's `cordis.patch.yml` is needed. Existing sessions still recorded as `workspace-write` need to switch explicitly:

```text
/permission auto-approve
```

### From GitHub (alternative)

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-auto#v1.0.5
```

Pin `#v1.0.5` for the verified release; `main` tracks development and is not recommended as a stable install source.

### Upgrade

```sh
dsh plugin --profile desktop add dsh-approval-auto@<version>
```

Or keep using a pinned GitHub tag:

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-auto#<new-tag>
```

Restart DSH or follow the reload prompt after upgrading. Existing sessions may need `/permission auto-approve` again if they were not on the new preset. See [CHANGELOG.en.md](CHANGELOG.en.md) for version-by-version changes.

> After upgrading from a local directory or an older version, make sure the plugin is reloaded: the new switches and tool guard in 1.0.4 require the new Host; refreshing only the client page gives the illusion of visible but unresponsive switches. The switch card shows save errors inline.

### Local development install

```sh
dsh plugin --profile desktop add "<absolute path to your clone>"
```

This records a `link:` dependency in your profile, suitable for development only; keep the directory in place. Use an exact npm version or pinned GitHub tag for distribution and reproducible installs.

## Permission presets and approval behavior

| Preset | Sandbox | Approval policy | Plugin behavior |
| --- | --- | --- | --- |
| `auto-approve` (自动审批（Flash）) | `workspace-write` | `ask` | Danger keywords / permanent-human rules / `danger-full-access` requires human (on by default) / allow rules / Flash / learning; three choices when a human is needed (turn grant can be disabled); records all automatic and human outcomes |
| `read-only` (只读) | `read-only` | `ask` | Native human approval; plugin only records the outcome from the side |
| `workspace-write` (工作区写入) | `workspace-write` | `ask` | Native human approval; plugin only records the outcome from the side |
| `danger-full-access` (完全访问) | `danger-full-access` | `never` | No approval requests, therefore no approval records |

> Available preset names and behavior depend on your profile's DSH configuration.

## Security boundary

- The Flash judge sees only the tool name, target sandbox mode, and the agent-written justification — not real command arguments or diffs, and no conversation history.
- The pre-execution tool guard sees real arguments and denies synchronously, but it is still not a sandbox: it only covers `pwsh` / `bash` and `read` / `read_image` / `write` / `edit` / `apply_patch` / `glob` / `grep`; it does not cover `cua_run_code`, MCP tools, custom tools, or other execution channels, and is no substitute for OS permissions, network egress limits, or human review. `glob` / `grep` only inspect their `path` argument, not the files a pattern would ultimately match. Turning the switch off removes this hard check.
- Built-in shell command analysis is a heuristic over command text, not a full shell parser (variables / command substitution, obfuscated/encoded commands, and dynamic commands inside nested interpreters can bypass it); path checks use normalized path strings, do not resolve the real target of symlinks, and do not inspect file contents.
- The optional `cc-safety-net` engine is downloaded/updated manually from Settings; the plugin never fetches it in the background. Downloads are restricted to `registry.npmjs.org` with hash verification, but the engine is still third-party code (MIT). Enabling it does not make the system absolutely safe; keep judging actual command risk and human decisions.
- Hard-risk categories depend on how the model classifies the rationale; danger keyword lists, permanent-human rules, allow rules, and the `danger-full-access` policy switch are yours to maintain. Keyword matching has tighter word-boundary/context rules but remains a heuristic over rationale text, not a deterministic barrier against malicious commands or prompt injection.
- **`danger-full-access` requires human** is on by default: while enabled, `danger-full-access` requests are sent to human confirmation before allow rules, Flash, and learning (danger keywords and permanent-human rules are still recorded first). Only when disabled may such requests be auto-approved by allow rules, Flash (`SAFE`), or non-learning paths; learning never auto-approves `danger-full-access`. This switch does not replace judging the real command risk.
- On judge timeout, error, unparseable output, or truncation, the plugin retries once and then asks a human; a failed judgment never auto-approves. A model can still misclassify a dangerous operation as safe, so maintain your rules and model choice carefully.
- "Approve all for this turn" skips all later escalation checks in that turn (including danger keywords, permanent-human rules, the `danger-full-access` policy, Flash, and hard-risk categories). Use it only when you trust the current task; it expires at turn end, reload, or restart, and the feature can be disabled completely in Settings.
- The plugin can only record requests that reach DSH's approval flow. Under an `approval: never` preset such as `danger-full-access`, those operations do not appear in the approval history.

## Test

```sh
npm test
```

The tests use a temporary `DSH_HOME` and a mock Cordis context; they make no real model requests and do not modify local approval data. Twelve groups cover: 7 regression scenarios, config corruption/backup recovery (4 cases), hardening (strict parsing negatives, reasoning/truncation, Windows/Chinese paths, rule guardrails, exact-hash learning, restore idempotency/concurrency, event pagination), turn-wide approval, clean exit (bundle-layer preset, no runtime profile writes, legacy cleanup with `defaultPreset` fallback and backup), clean-exit runtime (Host guard/listener/route disposal, Client style/timer cleanup, live profile residue removal), model selection, reasoning effort, record-all (std:timer compatibility injection; manual approval recording under non-auto presets; events API visibility), rules-policy (word-boundary/regex dangers, legacy default migration, permanent-human precedence, danger-full-access policy, learning switch and danger-mode exclusion, turn-grant switch), tool-guard (built-in shell command analysis, sensitive path read/write, plugin config protection, fail-closed arguments, live `toolGuardEnabled` switch), and engine-manager (mocked registry download/update/uninstall, already-enabled and already-latest prompts, sha1/sha512 integrity, tar path safety, live engine switch, stacked denials, dispose abort).

## Version history and license

- Current version: **1.0.5**. Full history in [CHANGELOG.en.md](CHANGELOG.en.md).
- License: MIT. Original copyright belongs to `moon09300731`; see [LICENSE](LICENSE).
