# 代码规范

这些规则来自这个仓库已经踩过的坑。审查时逐条检查；不满足就指出是哪一条。

## 评测语义

- 确定性检查是门禁；judge 只展示。不要让 judge 分数改变 pass/fail，除非明确改产品决策并更新 README。
- `pass → fail` 才算回归；分数波动不是回归。
- `requireExitZero: false` 只用于“任务完成但进程异常退出”的场景；不要用它掩盖真实失败。
- 每个 case 的每次 attempt 独立工作区；不要复用上一个 case 的目录或状态。
- 检查路径必须留在工作区内；`resolveInside` 是边界，不要用字符串拼接绕过。

## 证据

- JSONL 是事实来源；usage 取 `step_end.usage`，不要自己估算。
- transcript / meta 有截断上限；完整原始流保留在磁盘，报告里要能定位。
- 失败用例展示全部证据，不要短路。

## 兼容性

- 纯 ESM，无构建步骤；不要引入需要编译的依赖或 `prepare` 脚本。
- Node.js >= 20；CI 覆盖 Ubuntu + Windows。
- 跨平台：不要依赖 shell 引号或路径分隔符；用 `cross-spawn` / `child_process` 的参数数组。
- 公开 API（`index.js`、`src/runner.js`）改动要在 PR 里写明迁移方式。

## 测试

- 修 bug 先写一个在旧代码上失败的测试；测试要断言行为，不是实现细节。
- 测试不联网；用 `test/fake-dsh.js` 和临时目录。
- 测试结束要清理临时目录和子进程。
- 改 Windows 相关逻辑时，说明是否在 Windows 上跑过；没跑就写 `not run`。

## 提交

- 一个 PR 一件事；不夹带格式化/重命名。
- PR 描述写：现象、根因、改动、验证命令、风险、没跑什么。
