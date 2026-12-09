# 叙忆（Narramem）安装与卸载教程

[返回主页](../README.md) · [写卡教程](CARD_AUTHORING_GUIDE.md)

---

## 一、准备工作

1. **Node.js 20+**（与 SillyTavern 运行环境一致）
2. **pnpm**（如果还没装，终端运行一次 `npm install -g pnpm`）
3. 找到你本机 **SillyTavern 的根目录路径**（该目录下应能看到 `server.js` 与 `src/server-main.js`）

---

## 二、下载并构建

在任意空目录打开终端（Windows 用 PowerShell 或 CMD，macOS / Linux 用 Terminal），依次执行：

```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all
```

---

## 三、一键安装到 SillyTavern

按你的习惯二选一：

### 方式 A：启用双核默认入口（推荐，随时可切回原版）
```bash
node scripts/install.mjs --st-dir "你的SillyTavern完整路径" --enable-takeover
```
示例（Windows）：
```bash
node scripts/install.mjs --st-dir "D:\SillyTavern" --enable-takeover
```

### 方式 B：仅安装插件，保留原版首页
```bash
node scripts/install.mjs --st-dir "你的SillyTavern完整路径"
```

安装脚本会自动完成以下操作：
- 安装自包含后端插件到 `plugins/narramem`（包含内置写卡 Skill 与默认封面）
- 安装前端启动扩展到 `public/scripts/extensions/third-party/narramem-launcher`
- 备份 `config.yaml` 并自动开启 `enableServerPlugins: true`
- 若开启 `--enable-takeover`，会备份原 `src/server-main.js` 并登记 SHA-256 校验值

---

## 四、重启并开始使用

1. **关闭并重新启动 SillyTavern**；
2. 打开浏览器访问酒馆地址：
   - **方式 A**：直接进入叙忆界面；想切回原版点左下角「原版酒馆」，或访问 `/classic`、`/?native=1`；
   - **方式 B**：在原版酒馆顶栏点击「叙忆」入口，或直接访问 `http://127.0.0.1:8000/api/plugins/narramem/app/`（端口号以你实际酒馆为准）。
3. 进入后在 **「设置」** 检查或配置 API 渠道（支持直接读取 SillyTavern 已有渠道），在 **「预设」** 选用内置默认预设或切换为你自己的酒馆预设。

---

## 五、关闭接管与安全卸载

- **仅关闭默认首页接管**（还原 `src/server-main.js`，保留插件与全部数据）：
  ```bash
  node scripts/restore.mjs --st-dir "你的SillyTavern完整路径"
  ```
- **完整卸载插件并逐字节还原 SillyTavern**（默认保留你的所有存档与世界书 `data/<user>/narramem/`）：
  ```bash
  node scripts/uninstall.mjs --st-dir "你的SillyTavern完整路径"
  ```

执行完后重启 SillyTavern 即可恢复原状。
