# 部署指南

生产 Compose 只运行 AnimeStream App。MySQL/MariaDB、数据库迁移、管理员 seed、
HTTPS 反向代理和主机升级均由操作者或外部平台负责。GitHub Actions 发布镜像不等于
生产主机已经部署。

需要按步骤发布时，使用
[生产发布检查教程](./tutorials/production-rollout.md)；本页保留完整参考和限制。

## 1. 责任边界

| 组件 | 当前责任 |
|------|----------|
| Docker workflow | 先执行 `verify` 质量与边界门禁（`lint`、`typecheck`、`test`、`check:legacy`、`check:boundaries`），通过后再构建并推送 App 镜像与标签 |
| Android workflow | 检查并构建 APK；正式签名的 `main` 构建自动创建 GitHub Release（最新一个为 Latest），并只保留最新八个 |
| Compose | 启动一个 `app` 服务并检查进程存活 |
| 操作者 | 选择镜像、准备环境、审核/执行迁移、seed、反代、烟测、升级与回滚 |
| 外部数据库 | 创建数据库、备份、TLS、权限、容量和恢复 |
| HTTPS 反向代理 | 证书、域名、请求转发、超时和公网入口 |

`crawler/`、数据抓取、媒体下载和对象存储上传不属于 App 部署拓扑。

## 2. 发布前停止条件

出现以下任一情况时，不要继续生产启动：

- 数据库是空库，或无法确认当前 schema 与待应用迁移。
- 计划直接导入 `drizzle/baseline/0000-production-schema.sql`。该 baseline 的
  外键建表顺序以及 MySQL 8 / MariaDB 10.6 空库兼容性尚未完成验证。
- 数据库必须使用私有 CA。官方 Compose 和生产镜像当前没有挂载 CA 文件，单独设置
  `DATABASE_TLS_CA_FILE` 不会让宿主机文件出现在容器内。
- 没有数据库备份或未经审核的恢复方案。
- `deploy/.env` 尚未填写 `APP_IMAGE`，Compose 无法启动。
- 使用本地构建的镜像，却没有在 `deploy/.env` 填写 `ANDROID_UPDATE_REPOSITORY`。CI 构建的镜像会把
  构建仓库 `github.repository` 烘焙为默认值，本地构建没有；缺少或写成空值会让更新提醒接口返回
  404（App 提示检查更新失败）。启动后用 `/api/health` 的 `features.androidUpdates` 确认为 `true`。
- 不知道要部署的镜像 tag，或该 tag 尚未由 Docker workflow 发布。
- 反向代理、域名或 `SITE_URL` 尚未确定。

空库基线和私有 CA 需要独立实现、隔离验证和评审，不能通过补一条文档命令绕过。

## 3. 环境与私有 CA 限制

```bash
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
```

在 `deploy/.env` 中填写：

| 变量 | 生产要求 |
|------|----------|
| `DATABASE_URL` | 外部 MySQL URL；密码特殊字符需 URL 编码 |
| `DATABASE_TLS_MODE` | 远程生产数据库必须为 `required` |
| `DATABASE_POOL_*` | 连接池上限、空闲连接与超时；模板值可作为起点 |
| `SITE_URL` | 用户实际访问的 HTTPS origin，不得带路径、查询或片段 |
| `ANDROID_UPDATE_REPOSITORY` | 发布 APK 的 GitHub 仓库 `owner/name`；CI 镜像默认为构建它的仓库，通常保持注释。写成空值时 `/api/android/update` 返回 404，App 检查更新失败 |
| `APP_IMAGE` | 镜像名 `owner/name`（不含 tag），Compose 用 `APP_IMAGE:IMAGE_TAG` 拉取 |
| `INDEXNOW_ENDPOINT` | 可选；覆盖 IndexNow 提交地址，默认使用协议共享端点 |
| `SESSION_SECRET` | 至少 32 字符且不能是占位值 |
| `APP_ENCRYPTION_KEYRING` | JSON 对象；每个值是规范 Base64 的 32 字节密钥 |
| `APP_ENCRYPTION_CURRENT_KEY_ID` | keyring 中当前存在的 key id |
| `APP_HOST_BIND` | 模板为 `127.0.0.1`，不要无意改为公网监听 |
| `APP_PORT` | 模板为 `13000`；Compose 未读取模板时 fallback 为 `3000` |
| `IMAGE_TAG` | 本地构建使用 `manga`；远端生产使用已发布的不可变 tag |
| `PULL_POLICY` | 本地构建使用 `never`；远端拉取使用 `always` |

网站与 APK 都按目录里的原地址直连图片和视频，服务端不转发媒体，也没有相关变量。

Session/keyring 的正确生成方式见
[开发指南](./development.md#2-配置)。keyring 与数据库备份必须一起安全保管，
否则已加密的 SMTP、Turnstile 和漫画发布密钥可能无法恢复。

### 私有 CA

应用代码要求 `DATABASE_TLS_CA_FILE` 是容器工作目录内的相对路径。当前
`deploy/docker-compose.yml` 没有 volume，生产镜像也没有包含操作者的 CA。
因此，下列做法当前不成立：

```dotenv
# 当前官方 Compose 中不可直接使用
DATABASE_TLS_CA_FILE=certs/private-ca.pem
```

如果数据库证书不能由镜像内的系统信任链验证，请停止官方部署流程，先通过独立任务设计
只读 CA mount、容器内路径、权限和轮换流程，并用 `docker compose config` 与真实 TLS
连接验证后再部署。

## 4. 数据库与迁移

App 容器不会运行 SQL migration runner，也不会记录迁移版本。对已有且经过审核的数据库：

1. 备份数据库，并验证恢复路径。
2. 检查实际表、列、索引，确定目标版本真正待应用的 SQL。
3. 审核 DDL 锁、磁盘、耗时和向后兼容性。
4. 在维护窗口通过受控数据库客户端执行。
5. 记录已应用文件并检查结果。

目标版本包含漫画阅读与收藏/历史分页时，检查清单必须包含：

- `0018-manga-reading-progress.sql`
- `0019-library-pagination-indexes.sql`

目标版本包含真实里番播放量与待验证注册流程时，还必须包含：

- `0020-anime-views.sql`
- `0021-pending-registrations.sql`
- `0022-dedupe-anime-tags.sql`
- `0023-clean-placeholder-manga-titles.sql`

`0021-pending-registrations.sql` 创建 `pending_registrations` 表，用于存储验证码阶段的待注册申请与跨实例 120 秒重发冷却时间戳。与漫画进度或播放计数不同，**`pending_registrations` 没有任何运行时懒建表兜底**：遗漏该迁移会导致所有前台注册请求直接报错 500。

`0022-dedupe-anime-tags.sql` 清理 `tags` / `anime_tags` 中的 `add` / `remove` 爬虫噪声与带括号的重复标签，将关联作品归并至规范标签行并确保 `tags_name_uidx` 与 `anime_tags_anime_tag_uidx` 唯一索引存在；执行前请先备份 `tags` 与 `anime_tags`。

`0023-clean-placeholder-manga-titles.sql` 清理 `mangas` / `manga_chapters` 标题及 `slug` 末尾的 `绅士漫画源：https://...` 等图源推广尾巴，并将未回填真实标题的 `wnacg:xxxx` 等源键占位符漫画设为 `is_published = 0`；执行前请先备份 `mangas` 与 `manga_chapters`。

`0019` 会在每条 DDL 前检查索引，可在部分完成后重试，但仍可能影响大表。历史
`0010-0013` 可能留下当前 App 不读写的 works 表；不要因为编号连续就盲目重放或删除。

`0020` 创建 `anime_view_days` 与 `anime_view_dedup`，并**执行** `UPDATE animes SET view_count = 0`。
现有播放量全部是爬虫写入的随机种子，清零后详情页「N 次播放」才是真实去重计数。该重置不可逆：
`sort=popular`、首页/相似推荐的热度回退和「N 次播放」会立即归零，并随真实流量回升，目录排序
会明显变化。**执行这条迁移前必须先备份数据库。** 应用本身永远不会执行这条语句。

### 当前运行时 DDL

“Compose 不自动迁移”不等于“App 永远不发 DDL”。当前漫画榜单、漫画进度与里番播放统计路径
可能懒执行 `CREATE TABLE IF NOT EXISTS`，涉及：

- `manga_view_days`
- `manga_view_dedup`
- `manga_reading_progress`
- `anime_view_days`
- `anime_view_dedup`

应通过正式迁移预先准备这些表，并在应用账号权限策略下验证榜单、漫画阅读和进度路径。
不要依赖懒建表补齐其他 schema。

## 5. 选择镜像

两个 Compose 清单自身的未设置 fallback 都是：

```text
IMAGE_TAG=manga
PULL_POLICY=never
```

注意 `deploy/.env.example` 模板面向远端拉取部署，默认包含 `PULL_POLICY=always`（与 `IMAGE_TAG=manga`）。因此本地构建主机复制模板后，必须在 `deploy/.env` 中显式把 `PULL_POLICY` 设为 `never`，避免后续执行 `docker compose up -d` 时改为从镜像仓库拉取。

### 路径 A：本地构建

在仓库根目录（将 `APP_IMAGE` 设为与 `deploy/.env` 一致的 `owner/name`）：

```bash
docker build -t "$APP_IMAGE:manga" .
cd deploy
IMAGE_TAG=manga PULL_POLICY=never docker compose up -d
```

### 路径 B：拉取已发布镜像

生产优先选择 Docker workflow 已发布并验收的 commit SHA tag，而不是可移动的
`latest`。把实际 tag 写入 `deploy/.env`：

```dotenv
IMAGE_TAG=<已发布且验证过的 commit-sha tag>
PULL_POLICY=always
```

替换占位值后执行：

```bash
cd deploy
docker compose config -q
docker compose config --services
docker compose config --images
docker compose pull app
docker compose up -d --no-build
```

`--services` 应只输出 `app`，`--images` 应输出预期 tag。不要在工单或日志中粘贴
完整 `docker compose config` 输出，因为解析后的环境可能包含秘密。

CI 发布的常用标签包括 `latest`、`main`、`manga`、commit SHA 和版本 tag
对应的 SemVer 标签。生产选择由操作者负责。

## 6. 启动与健康检查

```bash
cd deploy
docker compose ps
docker compose logs --tail=100 app
```

复制模板且没有改端口时：

```bash
APP_CHECK_ORIGIN=http://127.0.0.1:13000
curl -fsS "$APP_CHECK_ORIGIN/api/live"
curl -fsS "$APP_CHECK_ORIGIN/api/ready"
```

若修改了 `APP_PORT`，同步修改 `APP_CHECK_ORIGIN`，不要假设 shell 会自动读取
`deploy/.env`。

| 端点 | 成功含义 | 不保证 |
|------|----------|--------|
| `/api/live` | Node.js 进程可以响应 | 数据库、迁移、登录和业务可用 |
| `/api/ready` | 生产有 `DATABASE_URL` 时 `SELECT 1` 成功 | 所有表、列、索引或业务查询可用 |
| `/api/health` | 数据库诊断查询成功；`features.androidUpdates` 为 `true` 表示更新清单已配置 | 完整业务可用；失败响应当前可能包含底层错误 |

Compose healthcheck 只调用 `/api/live`。容器显示 healthy 仍可能存在数据库或 schema
问题。换镜像后务必看一眼 `/api/health` 的 `features`：`androidUpdates` 为 `false` 时网站照常
可用，但 APK 会提示“检查更新失败”。

## 7. 反向代理

复制模板时，App 监听宿主机 `127.0.0.1:13000`，容器内端口始终为 `3000`。
反向代理应：

- 终止 HTTPS，并转发到宿主机回环地址的 App 端口。
- 转发 `Host`、`X-Forwarded-Proto` 和可信的客户端 IP 头。
- 为请求体、连接和响应设置合理上限与超时。
- 不直接向公网暴露 App 宿主端口或数据库端口。

`SITE_URL` 必须与用户实际访问的 HTTPS origin 一致。配置代理后，从外部网络检查
`https://<域名>/api/live` 和代表性页面。

## 8. 预热与烟测

数据库连接默认建立超时为 5 秒；只有调用数据库重试 helper 的路径，才会对瞬时连接错误最多
重试两次，不能把它视为所有查询的保证。里番列表、漫画列表、标签和广告读取使用有界进程内
缓存；容器重启后缓存为空。

启动后可请求以下端点进行小流量预热：

```bash
curl -fsS "$APP_CHECK_ORIGIN/api/animes?limit=1" >/dev/null
curl -fsS "$APP_CHECK_ORIGIN/api/mangas?limit=1" >/dev/null
curl -fsS "$APP_CHECK_ORIGIN/api/tags?limit=1" >/dev/null
curl -fsS "$APP_CHECK_ORIGIN/api/ads" >/dev/null
```

随后通过 HTTPS 和浏览器完成：

- 首页、里番列表/详情、播放页
- 漫画列表、详情、章节图片与榜单
- 登录、收藏、观看/阅读历史分页
- 管理后台登录与概览
- 已启用时的 SMTP 测试、Turnstile 和漫画发布
- Android 更新清单 `/api/android/update`

任一关键路径失败时停止发布，不要用 `/api/live` 的成功覆盖业务失败。

## 9. 升级与回滚

升级前：

1. 记录当前 App tag、数据库版本和配置文件备份位置。
2. 备份数据库并审核目标 SQL。
3. 确认新镜像已经发布，且架构/质量检查通过。
4. 完成所需迁移后再替换 App。

远端镜像升级使用新的不可变 tag 更新 `deploy/.env`，再执行：

```bash
cd deploy
docker compose pull app
docker compose up -d --no-build
docker compose ps
```

完成第 6-8 节的检查后才结束维护窗口。

App 回滚时，把 `IMAGE_TAG` 改回先前已验证的 tag，再执行相同的 pull/up 命令。
数据库回滚是独立恢复操作，必须使用升级前审核的恢复方案。不要假设旧 App 一定兼容已经
前向迁移的数据，也不要依赖容器自动回滚数据库。

## 10. Actions、Releases 与 Android

Docker workflow 在 main push、`v*` tag 或手动触发时构建并推送镜像；它没有生产
主机部署步骤。

Android workflow 构建：

- `arm64-v8a`
- `armeabi-v7a`
- `x86_64`
- `x86`
- `universal`

`main` push 在四个生产签名 Secrets 完整且证书摘要匹配时自动创建 `build-*` GitHub
Release，并把最新一个标为 Latest（不使用 prerelease）；分支、PR 或缺少签名配置时只产生待验收
Artifact。APK 不进入 App 镜像。

保留策略：

- Android workflow 发布后只保留最新八个 `build-*` Releases，更早的 Release 与标签一并删除。
- Docker workflow 推送镜像后只保留 Docker Hub 上最新八个提交 SHA 版本标签；`latest`、`manga`、
  分支名和 `v*` 语义化版本标签不会被删除。`DOCKERHUB_TOKEN` 必须具备删除权限，否则该任务失败。
- 两个 workflow 的 cleanup 仍按创建时间保留整个仓库最新五次 Actions runs，并只删除更早且已完成的
  runs；这与 Releases、镜像标签无关，也不会触碰当前生产容器。

Android 签名、ABI 与 Build 39 迁移见 [移动端文档](./mobile.md)。

## 11. 常见故障

| 症状 | 先检查 |
|------|--------|
| `docker compose pull` 不拉取 | `IMAGE_TAG` 是否真实存在，`PULL_POLICY` 是否仍为默认 `never` |
| 容器 healthy，但页面超时 | `/api/ready`、App 日志、数据库 DNS/TLS/白名单、代表性目录查询 |
| `/api/ready` 成功但功能报缺表 | ready 只做连接检查；核对实际 schema 和迁移记录 |
| 私有 CA 文件不存在 | 官方 Compose 未挂载 CA；停止并完成独立 mount 方案 |
| APK 新作品无图、旧作品正常 | 用手机浏览器直接打开目录里的图片原地址，确认图片主机可达并返回图片 |
| APK 提示“检查更新失败” | `/api/android/update` 是否 404，`features.androidUpdates`；`ANDROID_UPDATE_REPOSITORY` 是否为空或大小写与 GitHub 不一致 |
| 漫画榜单/进度失败 | 核对 `0017`、`0018`、账号 DDL 权限和 App 日志 |
| 新 APK 未出现在 Releases | 确认是 `main` 的正式签名构建且工作流全绿；分支、PR 或 `internal-debug` 构建不会发布 |
| 旧 Release 或旧镜像标签消失 | 保留策略只保留最新八个 `build-*` Release 与八个 SHA 镜像标签；需要长期保留的版本请另行归档 |
| 旧 Actions run 消失 | cleanup 只保留仓库级最新五次；到 Releases 检查正式 APK，不把 run 当 Release |
