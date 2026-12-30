# Everything Hub for Obsidian

**[快速安装](https://harryhuang0719.github.io/Obsidian-Everything-Hub/)　·　[下载桌面安装包](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases/latest/download/cdh-deal-hub.zip)　·　[翻阅产品介绍](https://harryhuang0719.github.io/Obsidian-Everything-Hub/Everything-Hub.pdf)　·　[完整手册](docs/USAGE.md)**

九点半开会。工厂的计划写着 12 月 30 日，客户访谈却写着 1 月 4 日。哪天算交付？

在 Everything Hub 里，点开会议旁的项目资料，把两篇原文并排看：**前一个是出货日，后一个是验收日。** 选中「会后索取签字版验收单」，填上跟进日期，保存为一条能回到原文的行动。

[![Everything Hub 是基于 Obsidian 的第三方项目管理插件。点击查看笔记属性、双链和原生编辑器集成演示](docs/showcase/cover.webp)](https://harryhuang0719.github.io/Obsidian-Everything-Hub/Everything-Hub.pdf)

Hub 把现有 Markdown 笔记、附件、会议和行动按项目串起来。继续使用 Obsidian 原生编辑器，无需先整理目录，也不需要 AI 账户。下方均为虚构项目的界面演示。

**v3.7.0** · macOS、Windows、iPhone、iPad · [可编辑演示文稿 PPTX](https://harryhuang0719.github.io/Obsidian-Everything-Hub/Everything-Hub.pptx) · [发行说明与 SHA256SUMS](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases/tag/3.6.0) · [English quick start](#english-quick-start)

## 快速安装

先在 Obsidian 里打开**目标库**。插件列表里的名字是 **CDH Deal Hub**，插件 ID 为 `cdh-deal-hub`。个人库显示 Everything Hub，团队库显示 Deal Hub，用同一个包。每个库、每套独立的配置目录都要确认是否已经安装。

### 手机、iPad 和电脑：推荐用 BRAT

1. 用 Safari 或系统浏览器打开 **[快速安装页](https://harryhuang0719.github.io/Obsidian-Everything-Hub/)**。在「设置 → 第三方插件」允许使用插件。第一次用 BRAT，点「打开 BRAT 详情」安装并启用；已启用直接到下一步。
2. 返回安装页，点 **用 BRAT 添加 Hub**。安装页会预填公开仓库和最新版。核对库名与仓库，确认安装。无需 GitHub 令牌。
3. 确认 **CDH Deal Hub** 已启用。点安装页的「快速设置与权限」，或在 Obsidian 命令面板搜索同名命令。只用本机时，点 **先用本机** 或 **打开工作台** 即可。

> 当前 [BRAT](https://community.obsidian.md/plugins/obsidian42-brat) 及加密配对需要 Obsidian **1.11.4+**。应用链接若被拦截，回到目标库，运行 `BRAT: Add a beta plugin for testing`，粘贴下一行，选最新正式版。不要把配对码填到这里。

```text
harryhuang0719/Obsidian-Everything-Hub
```

<details>
<summary><strong>电脑手动安装、升级或回退</strong>（不需要 BRAT，Hub 最低支持 Obsidian 1.8.7）</summary>

下载 [cdh-deal-hub.zip](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases/latest/download/cdh-deal-hub.zip)，不要下载 GitHub 的 Source code。首次安装时解压，将 `cdh-deal-hub` 文件夹放到库的 `.obsidian/plugins/` 中。自定义配置目录请替换 `.obsidian`。不要多套一层同名目录。

```text
.obsidian/plugins/cdh-deal-hub/
  manifest.json
  main.js
  styles.css
```

重启 Obsidian，在「设置 → 第三方插件」启用 **CDH Deal Hub**。Windows 的本地库目录名需避开 `< > : " / \ | ? *`，不必为此改其他设备的库名。

**更新**：保存草稿，BRAT 用户可用 BRAT 检查更新。手动安装的用户先停用 Hub，只替换上面三个程序文件，再重新启用。**保留原目录里的 `data.json`，不要删除插件再重装。** 已配对设备从 3.0.0 升级无需重建配对。要回退程序，可从[历史版本](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases)取回原版三件套；先备份，回退程序不等于回滚笔记或同步数据。

**校验 ZIP**：对照同一次发布的 `SHA256SUMS`。macOS 运行 `shasum -a 256 cdh-deal-hub.zip`；Windows PowerShell 运行 `Get-FileHash .\cdh-deal-hub.zip -Algorithm SHA256`。

</details>

## 快速设置与权限

**先决定需不需要跨设备。** 工作台首次提示可以跳过。以后点左上角名称 →「设备与同步」→「快速设置与权限」，也可从命令面板或插件设置进入。设置只针对当前库和设备，不会在打开网页或扫码时授权。

| 你的用法 | 这台设备上怎么选 |
| --- | --- |
| 只看笔记、管理项目和行动 | 不勾选任何项目。直接打开工作台 |
| 在 Mac 本机看会议 | 只勾「读取本机日程」。只读，不写系统日历，也不自动共享 |
| 私人库在多端看项目和会议 | 在 Mac 分别勾「连接个人库」「读取本机日程」「在个人库发布工作日程」，一次点 **应用所选**。其他设备只需连接同一个私人库 |
| 在共享库中只配对自己的设备 | 每台设备选择**本人目录**。Mac 可同时选本机日历，点 **应用所选**。再按实际需要分别进入「阶段配对」和「日程配对」 |

首次确认私人库或成员目录后，保存草稿，在「第三方插件」里关闭、再开启一次 CDH Deal Hub，回工作台点 **继续设置**。读日历失败时，界面会区分「本机已授权」与「读取成功」。系统未放行不会开启新的发布，解决后可重新检查。

[![快速设置示例：连接个人库、读取本机和发布日程分开选择，可一起提交](docs/showcase/setup.webp)](docs/USAGE.md#快速设置与权限)

**共享库不要勾选个人库。** 个人库同步文件是明文，入会链接可能包含访问凭据。团队库普通笔记和 Inbox 仍对有权限的成员可见。若只为自己安装，请先确认 Obsidian Sync 没有同步第三方插件安装列表、启用列表和设置。无需为本插件开启这些同步选项。

Obsidian 的第三方插件继承应用的访问范围。这里的选择控制 Hub 功能，不代替系统安全设置。相机、文件和剪贴板仅在实际使用时按系统提示处理。请只安装信任的插件，并遵守团队政策。详见 [插件安全](https://help.obsidian.md/plugin-security) 和 [选择性同步](https://help.obsidian.md/sync/settings)。

## 用一篇笔记试试

在普通项目目录中新建一篇笔记，把下面这段放在文件开头。也可以对现有笔记使用文件菜单里的 **归入项目…**，预览确认后再改属性。

```markdown
---
project: 海岬智造
participants: [林经理, 陈工]
suppliers: [远岸材料]
---
# 首批交付计划
12 月 30 日出货。客户验收日期见 [[客户访谈]]。
会后索取签字版验收单。
```

1. 运行「打开工作台」，在「检索」输入 `海岬智造`。点击项目名进入档案。原有的 `company` 属性也能识别。
2. 在 Obsidian 中点 `[[客户访谈]]`，在目标笔记里写下验收日期，加上相同的 `project` 属性。等链接解析后，在项目的「关系图」查看两篇笔记如何相连。也可以从项目档案点「新建笔记」，此时内链要选实际生成的文件名。
3. 在第一篇笔记中选中最后一句，运行「选段转行动」。核对项目和跟进日期后保存。去「日程 → 行动」查看；这一步**不依赖系统日历**。

## 从会前到会后

<p align="center">
  <a href="docs/showcase/today.webp"><img width="31%" src="docs/showcase/today.webp" alt="今日：日期居中，优先处理本次交付会的行动"></a>
  <a href="docs/showcase/meeting.webp"><img width="31%" src="docs/showcase/meeting.webp" alt="会议准备：从日程打开资料包、上次纪要和跟进"></a>
  <a href="docs/showcase/list.webp"><img width="31%" src="docs/showcase/list.webp" alt="项目清单：在手机上查看阶段、下一步、材料和下次会议"></a>
</p>

- **今日**：日期居中，选出最多三件重点。会上临时切去笔记，手机点黄色 **Hub** 返回，原标签不用关。
- **一键收尾**：每个页面顶部都有入口。到期行动、会后纪要、项目动态和收件箱列在一张清单里，勾好一次处理，可整批撤销。拿不准的会议不替你决定，留给你核对。[怎么用](docs/USAGE.md#一键收尾)
- **看板**：拖动改变阶段，不移动文件。手机可点拖柄选阶段，电脑可用触控板横移。切到「项目清单」，按跟进日、下次会议或材料数比较不同阶段的项目。
- **日程**：「一周」看冲突，「时间轴」看当天。点会议打开简报和资料包；会后关联纪要，再安排跟进。第一次见的公司，从简报写第一篇纪要，[项目随之建好](docs/USAGE.md#会议纪要与行动)。同一台设备上有几个库时，一场会[只需处理一次](docs/USAGE.md#一场会只处理一次)。空闲时段只预填本库行动，不创建系统日历事件。
- **检索**：项目、笔记、会议、行动、文件、人物一起搜。点组名展开，常用条件可保存。人物按同名来源展示，不自动认定为同一个人。
- **空间 / 团队**：个人库可看 Eigen 研究与产品进展；团队库可按成员和项目看动态。显示模式不会改变数据权限。
- **归档**：收集文字、照片或附件，确认保存才写入收件箱。电脑上装了 Claudian 或 Codex Panel 时，积压的文件可以合成一份任务一次交给助手，由你核对后发送。同一台电脑上还有别的库时，可以勾选归档后在那边也放一份。[怎么用](docs/USAGE.md#收件箱一次交给助手) 周报从「今日 → 工作回顾」开始，核对 Markdown 预览后再复制。
- **Mac 可选**：会前 10 分钟和工作日收尾提醒，默认关闭。[开启方法](docs/USAGE.md#mac-提醒)

### 核对原文，不用把笔记搬进另一套系统

从档案选出最多 8 份常用资料，带到会议简报。在关系图里点「找路径」，沿当前图中真实的笔记内链查来源；属性或同属一个项目不算引用。两篇笔记可并排对照、按标题定位和查找正文。桌面支持按需正文索引，移动端检索只扫元数据。

[![两篇笔记中的交付日期：一边是工厂发货，一边是客户验收](docs/showcase/compare.webp)](docs/USAGE.md#摘录和双篇对照)

## 哪些内容会同步

**安装插件不会下载你的库，也不会给其他人安装插件。** 跨设备前先用一种同步服务把同一份库连接好。请勿在同一个文件夹上叠加 iCloud 和 Obsidian Sync。

| 内容 | 传递方式与边界 |
| --- | --- |
| 笔记、附件、纪要 | 沿用库原有的同步和可见范围。加密阶段配对不保护普通笔记 |
| 个人库的阶段、行动、备忘、置顶 | 每台设备自行确认连接。明文保存在 `00-System/DealHub/`，同步服务须能传输 JSON |
| 共享库的看板阶段 | 第一台电脑创建**阶段码**，自己的其他设备使用原码。只传阶段和必要的版本、回执，不传行动、备忘、置顶或日程 |
| 工作日程 | Mac 读取后另行选择发布。私人库用明文快照；共享库使用独立的**日程码**。Windows、iPhone、iPad 接收 Mac 的会议，不直接读取系统日历 |
| 会议的处理结果：关联了哪篇纪要、无需归档、选了哪个项目 | 保存在本机，这台设备上的几个库互相参考。不传到其他设备，只有 Mac 发布的日程带着项目标识 |
| 布局、资料包、常用检索、工作现场、今日重点、收件箱「不再提示」、提醒 | 各设备分别保存，不随拖动或配对发送 |

共享库里的配对文件在本人目录下的 `Hub Mobile/`。加密内容之外，其他成员仍可能看到文件名、大小和时间。**两种码不能混用，不要发到聊天、截图或笔记。** 看板和日程分别核对「已接收」回执；它代表收到对应版本，不代表设备此刻在线或有人已读。

[仅同步看板阶段](docs/USAGE.md#仅在自己的设备间同步项目阶段) · [日程配对与撤回](docs/USAGE.md#日程来源与配对) · [同步冲突与旧版完整记录](docs/USAGE.md#设备与同步)

## 常见问题

**安装按钮没反应，或跳到了另一个库？** 退出内置浏览器，换 Safari 或系统浏览器。库不对就取消，在目标库运行 BRAT 的添加命令。能看到插件但没打开工作台时，确认已启用 **CDH Deal Hub**，再运行「打开工作台」。

**看板是空的？** 等索引完成，清除筛选和阶段限制，查看历史。确认笔记已在本机下载，且有可识别的 `project`、`company` 或项目目录。模板和系统文件不会作为普通项目列出。

**只有行动，没有会议？** 在「日程」点右上角的来源。检查 Mac 是否已成功读取、已选择发布、仍在运行，接收端是否连到同一库。只同步过去 7 天至未来 14 天的合格工作会议，全天和节假日不发布。超过 15 分钟的快照会提示核对。不要用重建看板配对的方式修复日历。

**手机键盘挡住内容？** 点编辑工具栏里的「复制」「粘贴」或「收起键盘」。系统拒绝粘贴时可长按输入框使用原生菜单。找不到黄色返回按钮时，用文件菜单「返回 Hub 工作台」。[移动端说明](docs/USAGE.md#手机和-ipad-上返回-hub)

**常用快捷键**：`Ctrl / ⌘ + Shift + D` 打开工作台，`Ctrl / ⌘ + Shift + K` 快捷检索，`Ctrl / ⌘ + Shift + U` 收集资料。`/` 聚焦检索或看板筛选，`Esc` 关闭当前面板。快捷键冲突可在 Obsidian 设置中调整。

## English quick start

Everything Hub groups notes, files, meetings and follow-ups by project inside Obsidian. The plugin appears as **CDH Deal Hub**. The interface is primarily in Chinese.

1. Open the intended vault. Use the [installer](https://harryhuang0719.github.io/Obsidian-Everything-Hub/) to enable BRAT and add `harryhuang0719/Obsidian-Everything-Hub`, or extract the [desktop ZIP](https://github.com/harryhuang0719/Obsidian-Everything-Hub/releases/latest/download/cdh-deal-hub.zip) under `.obsidian/plugins/`. Keep `data.json` on upgrades.
2. Enable CDH Deal Hub. Run **快速设置与权限** (Quick setup). Leave everything unchecked for local use. Add a `project` property to a normal Markdown note, then search for it in **检索**.
3. Calendar access, publishing and device pairing are separate opt-ins. Private-vault sync uses plaintext files. Never enable it on a shared vault. Only use your own folder and devices for pairing.

## 本地构建

使用 Node.js 24 和 npm。仓库无需放在笔记库中。

```sh
npm ci
npm run typecheck
npm run build
npm test
```

插件运行只需 `main.js`、`manifest.json` 和 `styles.css`。[MIT](LICENSE) · MiniSearch 许可保留在构建产物中 · [演示截图图标许可](docs/showcase/LUCIDE-LICENSE.txt)