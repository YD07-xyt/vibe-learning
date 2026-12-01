---
name: vibe-learning
description: 打开 Vibe Learning：一个在本机网页里学东西的小程序，问一句，AI 边讲边画一张图讲给你听。用户说「/vibe-learning」「打开 Vibe Learning」「打开学习页」「我想学 X」「用 Vibe Learning 学 X」「Vibe Learning 怎么用」「更新 Vibe Learning」「让 Vibe Learning 能读我电脑上的文件」「Vibe Learning 打不开 / 报错」「卸载 Vibe Learning」时使用。
---

# Vibe Learning

这个 skill 所在的文件夹（上面写的 Base directory，常见为 `~/.agents/skills/vibe-learning` 或 `~/.claude/skills/vibe-learning`）就是整个程序。学是在浏览器的网页里学，OpenCode / dsh / Claude Code 负责打开、更新、切换后端和修问题。跟用户说话用中文、用大白话，不讲技术细节，除非他问。

下面的命令里，`$VL` 指这个文件夹。如果系统里没有 `node` 命令，用 `~/.vibe-learning/_node/bin/node` 代替 `node`。

## 打开

```bash
node "$VL/serve.mjs"
```

它会在后台开好本机服务（`http://127.0.0.1:4178`），如果代码有更新会自动重启服务，再在浏览器里打开首页（Linux 用 `xdg-open`，macOS 用 `open`；macOS 上也可以用 `open -a "Vibe Learning"`）。

打开以后，用一两句话告诉他首页在浏览器里开好了。他是第一次用、或者问怎么用，照下面「怎么用」讲给他。

## 我想学 X

先照「打开」把服务开起来（若不需要先开首页，也可后台拉起后等待），等 `curl -s --noproxy '*' http://127.0.0.1:4178/__vl` 有回应，再替他开一个项目（`<他的原话>` 照原样放进 JSON）：

```bash
curl -s --noproxy '*' -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:4178' -d '{"q":"<他的原话>"}' http://127.0.0.1:4178/api/new
```

拿到 `slug` 后在浏览器打开项目页，页面会自己开始回答这句话：

- Linux：`xdg-open "http://127.0.0.1:4178/<slug>/?ask=<他的原话，URL 编码>"`
- macOS：`open "http://127.0.0.1:4178/<slug>/?ask=<他的原话，URL 编码>"`

告诉他回答已经在浏览器里开始生成。

## 怎么用（讲给他听）

- 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
- 哪一段没看懂，用鼠标选中它，点「问 AI」，问答会挂在旁边；还能在旁边接着追问，或者点开成一整页。
- 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把他讲的画出来、帮他改对。改好的图能收进首页的「思维模型」。
- 默认使用本机的 OpenCode 回答，也支持切换到 dsh 或 Claude Code。学习记录只存在这台电脑的 `~/.vibe-learning/` 里。

## 切换后端或模型

可以直接在网页里切换：点首页输入框下方或学习页顶栏的后端/模型按钮，选择 **OpenCode** / **dsh** / **Claude Code** 以及对应模型（支持下拉选择或手动输入，按后端分别记住），点保存后下一次提问立即生效，不用重启服务。

也可以直接改 `~/.vibe-learning/settings.json`（或用环境变量 `VIBE_LEARNING_AGENT` / `VIBE_LEARNING_MODEL` 临时覆盖）：

```json
{
  "agent": "opencode",
  "model": ""
}
```

- `agent` 可选 `"opencode"`（默认）、`"dsh"`、`"claude"`。
- `model` 留空则跟随各后端默认模型（OpenCode 格式为 `provider/model`，dsh 格式为 `provider/model`，Claude Code 默认为 `opus`）。

## 更新

如果 `$VL` 是 git 仓库（含软链接指向的仓库）：

```bash
git -C "$VL" pull --ff-only
```

然后执行 `node "$VL/serve.mjs"`（服务发现代码变了会自动重启）；非 git 安装则运行 `bash "$VL/install.sh"`。学习记录不动。

## 让它能读电脑上的文件

页面上的 AI 默认只读得到每个学习项目自己的文件夹。他想让它讲自己电脑上的代码、软件、设置时，先用一句话说清：打开以后它能读这台电脑上的所有文件；它也会上网查资料，网页里万一藏着骗 AI 的话，可能被骗去读私人文件。他同意了，在 `~/.vibe-learning/settings.json` 里写 `{"readAnywhere": true}`（文件已经有别的内容就只加这一项），下一次提问起生效。想关掉，删掉这一项。

## 出问题

- **打不开首页 / 没反应**：运行 `node "$VL/serve.mjs"` 看报错；日志在 `~/.vibe-learning/server.log`。端口被占了，告诉他是哪个程序占的，或者用 `VIBE_LEARNING_PORT` 换端口。
- **提示找不到命令行工具**：确认当前后端（`curl -s --noproxy '*' http://127.0.0.1:4178/__vl` 里的 `agent`）对应的 `opencode` / `dsh` / `claude` 已安装并在 `PATH` 中。
- **OpenCode 报错或额度不足**：先在终端跑一次 `opencode run "你好"` 排查模型/网络；若未在 `opencode.json` 设默认模型，可在 `~/.vibe-learning/settings.json` 指定 `"model": "provider/model"`。
- **切到 dsh 时提示凭据或模型问题**：服务已内置临时 `--patch` 自动启用本地凭据并继承 `web` profile 的自定义 provider；若仍失败，可在终端运行 `dsh --profile web` 确认登录状态。
- **PDF 参考资料无法检索或预览**：确认系统已安装 `pdftotext`（Linux 可装 `poppler-utils`），然后在网页设置「本地知识库」中点「刷新索引」。
- **切到 Claude Code 时提示未登录或连不上**：在终端运行 `claude` 登录并确认网络/代理可用。改过代理环境变量后先 `node "$VL/serve.mjs" stop` 再重新启动。

## 卸载

先 `node "$VL/serve.mjs" stop`，再删掉快捷方式（Linux：`~/.local/share/applications/vibe-learning.desktop`；macOS：「应用程序」里的 `Vibe Learning.app` 和桌面快捷方式）以及 `$VL`（如果 `$VL` 是软链接，只删软链接还是连源仓库一起删，先问他）。学习记录在 `~/.vibe-learning/`，要不要删问他。

## 改它

想改页面、回答的样子或后端适配，在 `$VL` 里开一个会话，先读 `AGENTS.md`。
