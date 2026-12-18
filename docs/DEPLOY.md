# 部署与运维

第一次在本机运行？先看 [快速开始](../README.md#快速开始)。

## HTTPS 与反向代理

对外提供服务时，建议使用 HTTPS：可以直接提供证书，或使用反向代理（例如 Caddy、Nginx），并把 `FOLIO_ORIGIN` 设为实际访问地址。

直接提供 HTTPS：

```sh
FOLIO_ORIGIN=https://notes.example.com \
FOLIO_TLS_CERT=/路径/fullchain.pem \
FOLIO_TLS_KEY=/路径/privkey.pem \
./folio
```

反向代理需要支持 SSE 流式响应，浏览器通过它接收文件变更通知。

使用 [MCP](APPLICATION_API.md#agent-接入) 时，请转发 `/mcp` 和 `Authorization` 请求头，并把 `FOLIO_ORIGIN` 设为站点的实际来源（例如 `https://notes.example.com`）。客户端发来的 `Origin` 必须与之匹配，不要删除或改写它来绕过校验。

## Docker

镜像发布在 Docker Hub 的 `kakune55/folio`。仓库中的 [docker-compose.yml](../docker-compose.yml) 可直接使用：

```yaml
services:
  folio:
    image: kakune55/folio:latest
    ports:
      - "16111:8080"
    volumes:
      - ./workspace:/workspace
      - ./app-data:/app-data
    environment:
      FOLIO_ORIGIN: https://folio.example.com
    restart: unless-stopped
```

```sh
docker compose up -d
```

容器内已监听 `0.0.0.0:8080` 并使用 Secure Cookie，请通过 HTTPS 反向代理访问，不要把端口直接暴露到公网。若确实要在本机用 HTTP 直连，需在回环地址下设置 `FOLIO_SECURE_COOKIE=false`。

需要本地构建镜像时，可用 [compose.yaml](../compose.yaml) 配合 `make image`；配置见 [Dockerfile](../Dockerfile)。

## 配置

| 变量 | 默认值／用途 |
| --- | --- |
| `FOLIO_STORAGE_BACKEND` | `local`（默认）或 `s3` |
| `FOLIO_S3_BUCKET`／`FOLIO_S3_PREFIX` | S3 桶名与对象前缀（前缀可选） |
| `FOLIO_S3_ENDPOINT` | 可选的 S3 兼容服务 HTTP(S) 地址，AWS S3 留空 |
| `FOLIO_S3_EXCLUSIVE_WRITER` | 默认 `false`。仅当该前缀由单个 Folio 实例独占写入时，才可设为 `true` 启用增量配额统计 |
| `FOLIO_S3_PATH_STYLE` | `false`，兼容服务按需设为 `true` |
| `FOLIO_S3_REGION` | S3 地域，未设置时使用 `us-east-1` |
| `FOLIO_S3_ACCESS_KEY`／`FOLIO_S3_SECRET_KEY` | S3 模式必填，访问密钥对 |
| `FOLIO_WORKSPACE` | `./workspace`，local 工作区目录 |
| `FOLIO_APP_DATA` | `./app-data`，数据库和搜索索引 |
| `FOLIO_ADDR` | `127.0.0.1:8080` |
| `FOLIO_DEMO_MODE` | `false`；设为 `true` 启用 `folio` 演示账号并锁定密码管理 |
| `FOLIO_PASSWORD_FILE` | 仅首次初始化使用的私有普通密码文件 |
| `FOLIO_SECURE_COOKIE` | `true`；`false` 只允许回环 IP |
| `FOLIO_TLS_CERT`／`FOLIO_TLS_KEY` | 直接 HTTPS 证书与私钥，须同时设置 |
| `FOLIO_ORIGIN` | 精确外部来源，例如 `https://notes.example.com` |
| `FOLIO_MAX_TEXT_BYTES` | `5 MiB`，文本编辑上限 |
| `FOLIO_MAX_IMAGE_BYTES` | `20 MiB`，图片上限 |
| `FOLIO_MAX_PDF_BYTES` | `50 MiB`，PDF 上限 |
| `FOLIO_MAX_ATTACHMENT_BYTES` | `100 MiB`，其他附件上限 |
| `FOLIO_MAX_IMAGE_PIXELS` | `3200 万`，图片像素上限 |
| `FOLIO_MAX_INDEX_BYTES` | `5 MiB`，正文索引上限 |
| `FOLIO_RATE_LIMIT_BYTES` | 未设置或为空时关闭；正整数，每个 HTTP 请求的请求体与响应体合计每秒字节数，允许突发一秒额度 |
| `FOLIO_TRAFFIC_RESET` | 每周流量重置时刻，默认 `mon 00:00`；格式如 `sun 23:30`，星期取 `mon` 至 `sun`（不区分大小写），使用服务器本地时区（由 `TZ` 控制） |
| `FOLIO_SHARE_CHALLENGE` | `true`；进入公开分享前须完成 ALTCHA 工作量验证，设为 `false` 关闭 |

环境变量提供启动初值；管理员在线保存的文件／索引限制以 `app.db` 持久值为准，重启保留，索引上限变化自动重建。降低限额不会删除文件，但已有超限文本可能需恢复上限后才能编辑，仍可下载原件。

local 模式下，`workspace` 与 `app-data` 不能相互包含。同一工作区只运行一个实例，避免外部工具并发写入。

## S3 工作区

正文、附件、回收站、分享快照和历史快照可存入 S3 兼容对象存储，`app-data` 仍需本地持久目录。设置以下环境变量后启动：

```dotenv
FOLIO_STORAGE_BACKEND=s3
FOLIO_S3_ENDPOINT=https://s3.example.com
FOLIO_S3_BUCKET=folio
FOLIO_S3_ACCESS_KEY=你的AccessKey
FOLIO_S3_SECRET_KEY=你的SecretKey
```

AWS S3 可省略 endpoint；地域、前缀和路径风格见上表。工作区下载与预览按需从 S3 读取，兼容服务须支持条件 GET 和字节范围请求。

默认每次增加用量前都会重新统计对象。开启独占写入后，普通保存按字节差额更新，账号配额和索引大小仍实时核对。重启、批量变更或统计超过一分钟后，下次增长写入会重新统计。其他工具或生命周期规则会修改对象时，请保持默认值，否则用量可能暂时不准确。

请为系统临时目录预留磁盘空间，避免使用容量不足的内存盘。每个后端有两组独立的暂存名额：

- **上传与复制**：最多同时暂存 4 个文件。附件先收齐并校验，达到 16 MiB 时首次探测条件合并能力。通过后按 8 MiB 分片，每个文件最多并行传输 3 片；探测未通过则使用单次条件写入。若服务不支持双条件复制，移动、回收和创建快照也会借用临时目录。
- **快照和 MCP 下载**：超过 4 MiB 的文件先写入私有临时文件，最多同时暂存 4 个。下载结束后释放。实时分享可以按范围读取，快照即使只请求一段，也要先从 S3 读取完整对象并核对摘要。

分片仅用于 Folio 到 S3 的传输。请授予 `s3:AbortMultipartUpload` 权限，并配置存储桶定期清理未完成的分片上传，以回收进程中断时遗留的分片。合并结果不明时，先核对目标文件版本再决定是否重试。

S3 分享包转存逐文件核验和暂存，复用快照下载名额。编辑正文和转存时改写 Markdown 引用仍需在内存中处理单篇全文。

本地和 S3 配置可以同时保留，启动只加载 `FOLIO_STORAGE_BACKEND` 指定的后端。切换存储时先停服，选择空目标目录或前缀，再按迁移方向选择一条命令：

```sh
./bin/folio -storage-migrate local s3
./bin/folio -storage-migrate s3 local
```

迁移命令使用 `FOLIO_WORKSPACE`、`FOLIO_APP_DATA` 和 S3 配置。文件边传输边校验，单个文件上限为 1 GiB，文件清单仍会占用内存。中断后可用相同命令重试，已有目标文件与源内容不符时会停止，不会覆盖。

校验成功后，将 `FOLIO_STORAGE_BACKEND` 改为目标后端再启动。迁移会保留源数据。旧布局需先完成下节迁移。

## 升级与备份

升级前保存或下载草稿和待上传文件，停服并备份工作区存储（local 目录或 S3 前缀）及 `app-data`，再替换二进制／镜像并重启。

旧布局首次升级时，按启动提示迁移（Windows 使用 `folio.exe`）：

```sh
./bin/folio -migrate-storage -workspace ./workspace -app-data ./app-data
```

回收站与分享快照迁入用户工作区的 `.folio/`，分享库合入 `app.db`，原件保留。`.folio` 是系统保留目录，如有同名用户目录请先改名。迁移失败可按报错处理后重试；回退须恢复迁移前的工作区和 `app-data` 副本。

## 重置管理员密码

离线重置管理员密码须停服并先备份，使用同一二进制与现有 `app-data`，密码通过私有普通文件提供，不用明文命令行参数：

```sh
./bin/folio -reset-password -app-data ./app-data -password-file /私有路径/new-password
```

## 外部修改与搜索索引

在宿主机上直接修改文件不会触发搜索更新或 SSE，需要时在搜索窗口重建索引，或重启服务后访问工作区；打开文档仍有版本核对与冲突保护。
