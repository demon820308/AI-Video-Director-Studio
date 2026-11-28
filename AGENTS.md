# Project Engineering Governance Entrypoint

本项目启用轻量级工程治理规范，完整规则见唯一真相源：
- [.agents/skills/universal-engineering-governance-lite/SKILL.md](.agents/skills/universal-engineering-governance-lite/SKILL.md)

执行要求：
- 仅按当前任务从该目录按需读取对应 `workflows/*.md` 与 `references/*.md`，不一次性加载全部文件。
- 简单任务走短流程；跨模块、高风险或数据结构变更先调查与说明再实施。
- 本入口文件只做引用，不复制规则正文。
