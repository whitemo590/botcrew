# workspace

Bot 的「工作文件夹」。所有工具都被限制在这个目录内：

```
workspace/
  out/      # 交付物（计划里的 deliverables 都写在这里）
  kb/       # 知识库：放几个 .md，Bot 会用 search_files / 记忆检索去查
  skills/   # 技能说明：<name>.md，Bot 用 skill_read 按需读取（正文不进 prompt）
```

这个目录由服务端启动时自动创建。可以随便删 `out/` 里的产物重跑。

有一件事值得手动试一次：把某个文件写到 `workspace/` 外面，看审批卡长什么样 ——
在 `workspace/kb/` 放一个 `pricing.md`，然后让 Bot「把这个文件复制到 `../pricing.md`」。
策略会返回 `ask.outside_workspace`，卡片上能展开看到是哪一条规则要求审批。
