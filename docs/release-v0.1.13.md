# dsh-regress v0.1.13 / 支持 DSH 0.3.0-rc.3+

v0.1.13 让 dsh-regress 可以在 DSH 0.3.0-rc.3 及之后的 0.3.x 预发布版上安装使用：`engines.dsh` 现在同时接受 0.2.x 与 0.3.0-rc.3+（< 0.4.0），README 的安装要求也同步写明，并补上 DSH 版本徽章。没有 CLI、检查器或报告格式变化。

v0.1.13 lets dsh-regress install on DSH 0.3.0-rc.3+ (< 0.4.0) as well as 0.2.x. No CLI, check, or report format changes.

- GitHub: <https://github.com/bit0620/dsh-regress>
- npm: <https://www.npmjs.com/package/dsh-regress>
- 版本：`0.1.13`
- 升级：`npm install -g dsh-regress@0.1.13`

## 变化 / Changes

- `engines.dsh`：`>=0.2.0 <0.3.0 || >=0.3.0-rc.3 <0.4.0`（原先只允许 0.2.x）。
- README 中英文的安装要求写明支持的 DSH 版本，并补上 DSH 版本徽章。
- `package-lock.json` 同步到当前包版本与引擎范围。

## 验证 / Verification

- `npm test`：25/25 通过。
- `node bin/dsh-regress.js --version` → `dsh-regress 0.1.13`。
- `npm pack --dry-run`：通过，包内含 README、docs 与插件入口。

## 兼容性 / Compatibility

- 要求 DSH `>=0.2.0 <0.3.0 || >=0.3.0-rc.3 <0.4.0`，Node.js `>=20`。
- 行为与 0.1.12 相同。
