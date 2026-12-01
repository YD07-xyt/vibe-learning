# Vibe Learning

想学什么，写一句话。AI 回答你的时候，会一边讲一边把背后的道理画成一张图：有哪几样东西、它们怎么连、背后是哪条规律。看懂了图，你就能自己往下推。

它在你自己的电脑上运行（支持 **Linux** 和 **macOS**），默认使用 **OpenCode**，同时支持 **dsh**（DeepSeek Harness）和 **Claude Code**。

![首页：写一句想学的](docs/images/home.png)

![一步步翻的图：每页出一个变化，讲它的话就画在旁边](docs/images/step.png)

![翻到最后，整张图连起来](docs/images/answer.png)

## 能做什么

- **每个回答一张 AI 自己画的图**。图上写真名字（术语），每个跟一句大白话。讲的是有先后的事，图会一页一页翻：每页出一个变化，讲它的那句话就画在旁边，像老师在白板上边讲边画。
- **哪段没看懂，选中它接着问**。问答挂在旁边的备注里，备注还能展开成一整页，里面再选中再问。
- **记着你一路是怎么问下来的**。左边的目录、顶上的地图，重点的页可以标颜色。
- **复述**：想看看自己是不是真懂了，用自己的话讲一遍。AI 把你讲的画出来，和正确的对比，改掉想错的地方。改好的图可以收进首页的「思维模型」。
- **都在你自己的电脑上**：学习记录存在本机，提问走你本机的 OpenCode / dsh / Claude Code 登录和额度。

## 安装

需要 Linux 或 macOS，装好 [OpenCode](https://opencode.ai/)、dsh 或 [Claude Code](https://claude.com/claude-code) 其中任意一个。

**方法一（一键安装）**：在终端运行：

```bash
curl -fsSL https://raw.githubusercontent.com/YD07-xyt/vibe-learning/main/install.sh | bash
```

它会自动：
1. 检查本机已安装的 `opencode` / `dsh` / `claude`；
2. 安装到 `~/.agents/skills/vibe-learning/`（OpenCode 和 dsh 都会自动发现该共享 Skill 目录）；
3. 检查或按需下载 Node 22（放到 `~/.vibe-learning/_node/`，不动系统）；
4. 创建启动入口（Linux 写入 `~/.local/share/applications/vibe-learning.desktop`，macOS 创建 `Vibe Learning.app` 与桌面快捷方式）并打开首页。

**方法二（本地克隆并链接为共享 Skill）**：

```bash
git clone https://github.com/YD07-xyt/vibe-learning.git ~/.agents/skills/vibe-learning
node ~/.agents/skills/vibe-learning/setup.mjs
```

如果本地已经有仓库副本（例如自己 fork 的目录），直接软链即可让 OpenCode 和 dsh 同时生效：

```bash
mkdir -p ~/.agents/skills
ln -sfn /path/to/vibe-learning ~/.agents/skills/vibe-learning
node ~/.agents/skills/vibe-learning/setup.mjs
```

## 怎么用

- **打开**：在终端运行 `node ~/.agents/skills/vibe-learning/serve.mjs`、点击应用菜单/桌面图标，或在 OpenCode / dsh / Claude Code 里直接说「打开 Vibe Learning」。
- **学**：在首页写一句想学的东西，按回车。有先后的事，图会分几页，点「下一步」往下翻。
- **追问**：哪一段没看懂，用鼠标选中它，点「问 AI」。
- **复述**：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍。

## 切换后端与模型

默认后端是 **OpenCode**（如果未指定模型且 `~/.config/opencode/opencode.json` 未设置 `model`，会自动回退到 OpenCode TUI 最近使用的模型）。

可以在 `~/.vibe-learning/settings.json` 中切换后端或模型（下次提问立即生效）：

```json
{
  "agent": "opencode",
  "model": ""
}
```

- `agent`：`"opencode"`（默认）| `"dsh"` | `"claude"`，也可通过环境变量 `VIBE_LEARNING_AGENT` 临时指定。
- `model`：留空则使用后端默认模型（OpenCode 为 `provider/model`，Claude Code 默认 `opus`），也可通过 `VIBE_LEARNING_MODEL` 临时指定。
- **使用 `dsh` 时注意**：`dsh --profile headless` 默认禁用托管凭据存储（只读环境变量 / `~/.dsh/.env`）。如需复用已保存凭据，请在 `~/.dsh/profiles/headless/cordis.patch.yml` 中启用 `credentials`、`authorization`、`deepseek-account`。

## 要知道的

- **花的是你本机 AI 工具的额度**。每个回答都会按规范边想边画图，比平时简短聊天消耗更多 token。
- **学习记录**存在 `~/.vibe-learning/`，只在你的电脑上。
- **AI 能碰什么**：能上网查资料；默认只读得到每个学习项目自己的文件夹；只能往项目的 `files/` 里存东西；不能运行命令。想让它讲你电脑上的代码、软件，在 AI 助手里说「让 Vibe Learning 能读我电脑上的文件」（会先跟你说清楚风险）。

## 更新和卸载

- **更新**：在 AI 助手里说「更新 Vibe Learning」，或运行 `git -C ~/.agents/skills/vibe-learning pull --ff-only`。学习记录不动。
- **卸载**：运行 `node ~/.agents/skills/vibe-learning/serve.mjs stop`，删掉应用快捷方式和 `~/.agents/skills/vibe-learning`。

## 它是怎么运转的

```
浏览器里的页面  ⇄  serve.mjs（本机的小服务，127.0.0.1:4178）  ⇄  opencode run / dsh headless / claude -p
                         │
                  ~/.vibe-learning/<项目>/：问答、资料
```

页面把问题和这一页的来龙去脉发给本机的小服务，小服务调用你电脑上的命令行 AI，回答边写边传回页面，页面边收边画。回答的格式和画图的规矩在 `answer-spec.md`，设计为什么是现在这样在 `docs/design.md`，改它之前先读 `AGENTS.md`。

## 协议

[MIT](LICENSE)。页面用到的开源库（marked、DOMPurify、KaTeX）和它们的协议见 [`vendor/`](vendor/README.md)。
