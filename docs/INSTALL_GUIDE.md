# 叙忆（Narramem）安装、更新与卸载教程

[返回主页](../README.md) · [模块使用教程](USER_GUIDE.md) · [写卡教程](CARD_AUTHORING_GUIDE.md)

---

## 安装前必看（2 件事）

1. **为什么不能只在酒馆「安装扩展」弹窗里粘贴链接？**
   SillyTavern 界面里的「输入扩展程序的 Git URL 以安装」只能安装纯前端脚本，**不会安装后端 `Server Plugin`（`plugins/` 目录）**，也无法自动开启 `config.yaml` 的插件开关。把仓库地址贴进那个弹窗可以装上前端入口面板（不会报错），但必须按下面步骤在终端运行一次安装脚本才能启用完整后端引擎。
2. **安装完成后必须重启 SillyTavern**
   叙忆默认开启可逆入口接管，安装完重启酒馆后直接进入叙忆界面；随时可通过左下角「原版酒馆」或 `/classic` 切回原版。

---

## 一、环境要求

- **SillyTavern**：v1.19.0 及以上（建议先确认你的酒馆能正常启动）
- **Node.js**：v20 及以上（检查命令：`node -v`）
- **Git**：用于拉取仓库（检查命令：`git --version`）
- **pnpm**：v9 及以上（若未安装，在终端运行一次 `npm install -g pnpm`）

> 如何确认 SillyTavern 根目录？
> 打开你的酒馆文件夹，里面直接能看到 **`server.js`**、**`config.yaml`** 和 **`src/server-main.js`** 的那一层，就是根目录（例如 `D:\SillyTavern` 或 `~/SillyTavern`）。

---

## 二、全新安装步骤

### 1. 拉取并编译叙忆
在**任意非酒馆目录**的空文件夹打开终端（Windows 用 PowerShell / CMD，macOS / Linux / Termux 用 Terminal），依次执行：

```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all
```

> 看到最后输出 `built in ...s` 且无报错，即表示编译完成。

### 2. 一键安装到 SillyTavern
把下面命令中的路径替换成你的 SillyTavern 根目录：

- **Windows（PowerShell / CMD）**：
  ```bash
  node scripts/install.mjs --st-dir "D:\SillyTavern"
  ```
- **macOS / Linux / Android Termux**：
  ```bash
  node scripts/install.mjs --st-dir "/path/to/SillyTavern"
  ```

> **说明**：默认命令会直接启用叙忆作为默认入口；如果你只想作为平行插件安装、暂时保留原版酒馆首页，在命令末尾加上 `--no-takeover` 即可。

安装脚本会自动完成以下 4 件事（均有备份）：
1. 把自包含后端插件复制到 `SillyTavern/plugins/narramem/`（含内置写卡 Skill 与默认封面）；
2. 把轻量前端启动器复制到 `SillyTavern/public/scripts/extensions/third-party/narramem-launcher/`；
3. 自动备份 `config.yaml` 至 `data/_narramem/patch-backups/`，并开启 `enableServerPlugins: true`；
4. 备份原版 `src/server-main.js`（记录 SHA-256 校验值）并写入可逆入口接管。

### 3. 强制重启 SillyTavern
1. **彻底关闭正在运行的 SillyTavern 终端窗口**；
2. 重新启动 SillyTavern（如运行 `Start.bat` 或 `node server.js`）；
3. 浏览器打开酒馆地址（如 `http://127.0.0.1:8000`），即直接进入 **叙忆** 界面。

---

## 三、首次启动后 30 秒快速配置

1. **检查 API 渠道**：点左下角 **「设置」→「API 渠道与模型分配」**
   - 如果你之前在 SillyTavern 里配过连接配置（Connection Profiles），可以直接勾选复用；
   - 也可以新增自定义 OpenAI 兼容接口（填好 Base URL、API Key、拉取模型），并可按需把「主写手」「后台叙忆」「写卡工坊」分别指派给不同模型。
2. **选择预设**：点左侧 **「预设」**
   - 开箱自带一份默认 Agent 预设；
   - 列表里同时列出了你 SillyTavern `OpenAI Settings/` 里的全部已有预设，点选即可切换使用。
3. **开始玩或导卡**：点左侧 **「角色卡」**
   - 直接能看到酒馆原卡库里的角色卡，也可点右上角 **「导入 PNG 角色卡」** 或进 **「角色卡工坊」** 新建。

---

## 四、后续如何更新

```bash
cd sanmingyue-narramem
git pull
pnpm install
pnpm build:all
node scripts/install.mjs --st-dir "你的SillyTavern根目录"
```
更新完同样**重启 SillyTavern** 生效。你的存档、世界书和预设覆盖都在 `data/<user>/narramem/` 下，更新不会覆盖任何个人数据。

---

## 五、切回原版与安全卸载

- **临时切回原版酒馆**：点左下角 **「原版酒馆」**，或直接访问 `/classic`、`/?native=1`；在原版里点顶栏 **「叙忆」** 或扩展面板里的 **「进入叙忆界面」** 即可回来。
- **仅关闭默认入口接管（保留插件与数据）**：
  ```bash
  node scripts/restore.mjs --st-dir "你的SillyTavern根目录"
  ```
- **彻底卸载叙忆并逐字节还原 SillyTavern**：
  ```bash
  node scripts/uninstall.mjs --st-dir "你的SillyTavern根目录"
  ```
  卸载脚本会校验并逐字节还原 `src/server-main.js`，清理 `plugins/narramem` 与前端启动扩展，同时**默认完整保留你的所有存档与世界书（`data/<user>/narramem/`）**。执行后重启酒馆即可。

---

## 六、常见问题排查

| 现象 | 原因与解决办法 |
|---|---|
| 提示 `pnpm: command not found` | 先运行 `npm install -g pnpm`，重新打开终端后再执行。 |
| 提示「不是有效的 SillyTavern 目录」 | 检查 `--st-dir` 是否指向了包含 `src/server-main.js` 的根目录，路径含空格请用英文双引号包起来。 |
| 从酒馆「安装扩展」弹窗装完后提示未检测到后端插件 | 弹窗只装前端启动器，按本文「第二步」在终端执行 `install.mjs` 后重启酒馆即可。 |
| 重启后打开 `/` 还是原版酒馆 | 确认安装了没有加 `--no-takeover`，且终端启动日志里已加载插件 `narramem`；也可以先访问 `/api/plugins/narramem/app/` 确认后端已启动。 |
| 升级 SillyTavern 本体时 git 提示 `src/server-main.js` 有改动 | 升级 ST 前先跑一次 `node scripts/restore.mjs --st-dir "你的路径"` 还原原件，升级完 ST 再跑一次 `install.mjs` 即可。 |
