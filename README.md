# Obsidian-Everything-Hub

一个本地运行的 Obsidian 工作台。按项目整理笔记、附件、行动和备忘；电脑端用多列看板，手机从「今日」开始，平板支持分屏。插件显示名称 **CDH Deal Hub**，ID 为 `cdh-deal-hub`。

[最新版安装包](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases/latest/download/cdh-deal-hub.zip) · [发布记录和 SHA256SUMS](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases/latest)

## 安装与更新

每个库单独安装。插件本身需要 Obsidian 1.8.7 或更新版本；推荐升级到最新的 Obsidian，尤其是使用 BRAT 或加密配对的设备。安装只提供程序，不会下载笔记、本机设置或日程。

### iPhone、iPad 和其他设备：用 BRAT

1. 在 Obsidian 打开要使用的库。进入「设置 → 第三方插件」，确认允许使用第三方插件，浏览并安装、启用 [BRAT](https://community.obsidian.md/plugins/obsidian42-brat)。
2. 打开命令面板，运行 **BRAT: Add a beta plugin for testing**，或在 BRAT 设置中点击 **Add beta plugin**。
3. 输入 `harryhuang0719/Obsidian-Everything-Hub`，选择最新正式版本并安装。公开仓库不需要令牌。
4. 在「第三方插件」确认 **CDH Deal Hub** 已启用。通过命令面板搜索「打开工作台」。更新也可用 BRAT 完成。

如果在共享库内只想自己使用，请先确认 Obsidian Sync 没有同步第三方插件的安装列表、启用列表和插件设置。**不必为安装 Hub 开启这些同步选项。** 如果组织策略不允许第三方插件，请遵守该策略。同步笔记和分发插件是两件事。

[BRAT 安装说明](https://tfthacker.com/brat-plugins) · [Obsidian Sync 选择性同步](https://help.obsidian.md/sync/settings)

### Windows / macOS：手动安装

从 Release 下载 `cdh-deal-hub.zip`，不是 GitHub 自动打包的 Source code。解压后把 `cdh-deal-hub` 文件夹放到目标库的 `.obsidian/plugins/`，确认结构如下。如使用自定义配置目录，请相应替换 `.obsidian`。

```text
.obsidian/plugins/cdh-deal-hub/
  manifest.json
  main.js
  styles.css
```

更新前保存草稿、关闭插件，只替换这三个文件，**保留已有的 `data.json`**。不要再套一层同名文件夹。重启 Obsidian 后在「第三方插件」启用。Windows 本地目录名请避开 `< > : " / \ | ? *`。不必为了安装改动其他设备上的库名。

## 使用

- **看板**：在笔记属性中添加 `project` 或 `company`，同名项目会汇总。电脑上直接拖卡片。手机和平板上拖动卡片左下方的拖柄，在底部目标阶段上松手；也可以点按拖柄后选择阶段。拖到目标以外会取消。拖动只改变看板，不会移动文件。
- **手机导航**：底栏依次为「今日、看板、日程、检索、空间或团队、归档」。日程页可按日期查找行动；个人日历不会进入团队库。
- **今日与日程**：查看到期行动和最近进展。点击居中日期打开当天日程。没有日历源时，「日程」仍可管理行动。手机的「归档」可拍照、选文件或粘贴文字，写到当前库的 `1. Inbox/DealHub-Intake/`；共享库成员可见。单个移动端附件上限 64 MiB。
- **检索**：电脑按需建立正文索引，可在设置中关闭；移动端仅检索标题和元数据。AI 侧栏不是依赖，移动端不会调用桌面助手或迁移文件。
- **快捷键**：Windows 使用 `Ctrl+Shift+D` 打开工作台、`Ctrl+Shift+K` 快捷检索、`Ctrl+Shift+U` 收集资料。Mac 将 Ctrl 换成 Command。`/` 聚焦搜索，Esc 关闭档案。

## 设备与同步

点击工作台左上角名称，或运行「设备与同步」，可查看版本、当前库、同步状态和选项。个人与团队模式按库结构识别，视图切换不会授予同步权限。

- **个人库**：新设备默认仅本机保存。要同步行动、备忘、置顶和看板位置，请在自己的私有库中选择「连接个人库」，确认后重载插件。各设备须通过同一种库同步服务传递 `00-System/DealHub/` 中的 JSON 文件。此目录为明文，**不要在共享库启用**。不要叠用两种同步引擎。并发修改会保留不同版本，供本人选择。
- **团队库**：识别数字前缀的成员目录，例如 `10-A/` 和 `20-B/`。默认只在本机保存。加密配对要求 Obsidian 1.11.4+、Web Crypto 和各设备连接同一个库。只有本人已配对的设备参与同步。
- **工作日程**：新安装不会自动读取或发布 Mac 日程。仅 macOS 可授权「读取本机日程」；个人库另可选择「在个人库发布工作日程」。同步内容包括标题、时间、项目标识和受支持的 HTTPS 入会链接，可能包含入会凭据。不会发布会议备注、地点或参会人列表。Windows 和移动端可查看个人库的快照，不直接访问 Apple 日历。超过 15 分钟会提示可能过期。

### 仅在自己的设备间同步项目阶段

1. 各设备安装 2.4.0 或更新版本。点左上角工作台名称，核对「我的成员目录」相同。若更改，请重新加载插件。
2. 在第一台电脑点「仅配对看板阶段」。如果已经有「阶段配对码」，直接复制，**不要**在另一台电脑另建一组。
3. 等待库文件同步。在自己的其他设备上打开「设备与同步 → 使用已有配对码」，粘贴并连接。不要在共享笔记或聊天里保存配对码。其他成员可看见成员目录 `Hub Mobile/` 下的加密文件名、时间和大小，不能直接读取其中的项目阶段。
4. 拖动卡片或在档案里改阶段。另一台设备同步并合并后，原设备会收到回执；「1/2 台已接收」表示已配对的两台其他设备中有一台确认收到本机最新阶段。回执不是团队已读状态。离线修改会等待写入，若出现冲突，请在设备面板选择版本。

阶段通道只传递加密的项目标识、阶段变更、版本、平台类别和接收回执。行动、备忘、置顶、日历及文件均不随拖动同步。已有完整配对继续使用原通道，不会自动改为仅阶段。两种模式互不兼容。

## 本地构建

使用 Node.js 24 和 npm。在项目根目录依次运行 `npm ci`、`npm run typecheck`、`npm run build`、`npm test`。构建生成 `main.js`，配合根目录的 `manifest.json` 和 `styles.css` 安装。无需将仓库放进 Obsidian 库。

MIT，见 [LICENSE](LICENSE)。内置 MiniSearch，许可声明保留在构建产物中。