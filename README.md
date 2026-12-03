# Folio

[![Release](https://img.shields.io/github/v/release/Kakune55/folio?style=flat-square)](https://github.com/Kakune55/folio/releases)
[![Docker Pulls](https://img.shields.io/docker/pulls/kakune55/folio?style=flat-square&logo=docker)](https://hub.docker.com/r/kakune55/folio)
[![Stars](https://img.shields.io/github/stars/Kakune55/folio?style=flat-square&logo=github)](https://github.com/Kakune55/folio)
[![License](https://img.shields.io/github/license/Kakune55/folio?style=flat-square)](LICENSE)

Folio 是一个自托管的轻量 Markdown 和开发文件工作区，可在浏览器使用，旨在提供一个简洁的文档编辑体验，并且可以灵活地管理你的文件。

在 Folio 中，所有文件都是普通文件，没有专有的块数据库，也没有自定义 Markdown 语法。如果你不喜欢 Folio，可以随时停止使用，文件仍然可以用任何文本编辑器打开，也可以用常规方式备份。不造成任何负担。

如果你想要尝试 Folio，请查看下面的 [快速开始](#快速开始) 了解如何安装和配置。  
也可以使用 [demo 站点](https://demo.folio.128bit.cc) 体验 Folio 的功能，账户名和密码均为 `folio`，配额为 **100 MiB**。
## 功能

- **文件管理**：文件树和标签页，支持新建、重命名、移动、上传、下载和回收恢复。Markdown 图片使用相对路径，不要求放进固定目录。
- **编辑**：Markdown 有实时预览和源码两种模式，基于 CodeMirror 6 直接编辑原文。其他 UTF-8 文本也可以用源码模式编辑。
- **搜索与预览**：支持文件名和正文的全文搜索，统一入口，一次输入，即可快速找到所需内容。
- **分享**：支持方便易用的分享功能，生成只读链接，支持密码、到期时间和访问次数。如果你的朋友同样使用了来自同一 Folio 实例的链接，他们可以直接访问你分享的内容，并保存在自己的工作区中。
- **API**：为了提供程序化访问，Folio 提供了一套完整的 API，支持文件管理、搜索、分享和回收站操作，确保外部客户端可以安全地操作你的文件。
- **Agent**：提供 MCP 远程入口与精简的 `AGENT.md` 接入指南，保留 REST API。

### Agent 接入

MCP 客户端连接 `https://你的站点/mcp`，在客户端安全配置中设置 `Authorization: Bearer <Access Token>`，不把令牌放入 URL 或工具参数。入口与 Folio 同进程，采用无状态、JSON 响应的 Streamable HTTP，复用现有令牌权限、撤销及工作区绑定；不提供旧 SSE／stdio 或 OAuth，也不提供 OAuth 发现元数据。

仅操作已保存文件，支持浏览、按行读取、严格条件 diff 修改、新建、移动、回收恢复、搜索，以及有完整读取保护的全文更新、原始附件上传和下载；REST 能力保留。下载默认使用 MCP 原生图片或内嵌资源，也可显式选择短时单次 URL 作为兼容选项，但客户端 fetch 仍可能要求审批，PDF 读取能力由客户端决定。可让 Agent 按站点 `/api/v1/agent.md`（[源码](backend/internal/httpapi/AGENT.md)）接入；工具选择、版本保护与安全行为由 MCP 初始化说明和工具定义提供，参数、阈值及错误见 [OpenAPI](backend/internal/httpapi/openapi.json) 对应操作的 `x-folio-mcp`。下载 URL 是敏感凭据，不写入笔记或日志，不跟随跨站跳转。

反向代理须转发 `/mcp` 与 `Authorization`，将 `FOLIO_ORIGIN` 设为精确的外部来源（如 `https://notes.example.com`）；客户端发送 `Origin` 时须与其匹配，不要通过移除或伪造 `Origin` 绕过校验。此 JSON 响应入口不依赖旧 MCP SSE 传输，浏览器事件通知仍需下文的 SSE 代理支持。

## 快速开始

Folio 是单个可执行文件，内置前端资源。选择下面任意一种方式运行；首次启动会自动生成管理员密码。

无论哪种方式，都建议放在 HTTPS 之后：可以直接提供证书，或使用反向代理（例如 Caddy、Nginx），并把 `FOLIO_ORIGIN` 设为实际访问地址。

### 二进制

从 [GitHub Releases](https://github.com/Kakune55/folio/releases) 下载对应平台的压缩包（Linux amd64／arm64／armv7，Windows amd64／arm64），解压得到 `folio`（Windows 为 `folio.exe`），并用同名的 `.sha256` 文件校验。

```sh
tar -xzf folio_1.3.1_linux-amd64.tar.gz
./folio
```

默认监听 `127.0.0.1:8080`，数据和正文分别写入当前目录的 `app-data/` 与 `workspace/`。首次生成的管理员密码在 `app-data/initial-password`，账号为 `admin`。

直接提供 HTTPS：

```sh
FOLIO_ORIGIN=https://notes.example.com \
FOLIO_TLS_CERT=/路径/fullchain.pem \
FOLIO_TLS_KEY=/路径/privkey.pem \
./folio
```

### Docker

镜像发布在 Docker Hub 的 `kakune55/folio`。仓库中的 [docker-compose.yml](docker-compose.yml) 可直接使用：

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

需要本地构建镜像时，可用 [compose.yaml](compose.yaml) 配合 `make image`；配置见 [Dockerfile](Dockerfile)。

### 从源码运行

需要 Node.js 22.12+、npm、Go 1.27+ 和 Python 3。

```sh
make install
make run
```

访问 <http://127.0.0.1:8080>。开发时可在两个终端分别运行 `make api` 和 `make dev`，访问 <http://127.0.0.1:5173>，`/api` 代理到 8080。`make build` 会把前端嵌入并输出 `bin/folio`。

### 配置

| 变量 | 默认值／用途 |
| --- | --- |
| `FOLIO_STORAGE_BACKEND` | `local`（默认）或 `s3` |
| `FOLIO_S3_BUCKET`／`FOLIO_S3_PREFIX` | S3 桶名与对象前缀（前缀可选） |
| `FOLIO_S3_ENDPOINT` | 可选的 S3 兼容服务 HTTP(S) 地址，AWS S3 留空 |
| `FOLIO_S3_PATH_STYLE` | `false`，兼容服务按需设为 `true` |
| `FOLIO_S3_REGION` | S3 地域，未设置时使用 `us-east-1` |
| `FOLIO_S3_ACCESS_KEY`／`FOLIO_S3_SECRET_KEY` | S3 模式必填，访问密钥对 |
| `FOLIO_WORKSPACE` | `./workspace`，local 工作区目录 |
| `FOLIO_APP_DATA` | `./app-data`，数据库和搜索索引 |
| `FOLIO_ADDR` | `127.0.0.1:8080` |
| `FOLIO_DEMO_MODE` | `false`；设为 `true` 开启folio普通账号(锁定密码管理) |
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

local 模式下，`workspace` 与 `app-data` 不能相互包含。同一工作区只运行一个实例，避免外部工具并发写入。反向代理须支持 SSE 流式响应。

### S3 工作区

正文、附件、回收站、分享快照和历史快照可存入 S3 兼容对象存储，`app-data` 仍需本地持久目录。设置以下环境变量后启动：

```dotenv
FOLIO_STORAGE_BACKEND=s3
FOLIO_S3_ENDPOINT=https://s3.example.com
FOLIO_S3_BUCKET=folio
FOLIO_S3_ACCESS_KEY=你的AccessKey
FOLIO_S3_SECRET_KEY=你的SecretKey
```

AWS S3 可省略 endpoint；地域、前缀和路径风格见上表。S3 下载会完整读入内存，大小受附件上限约束；实现细节见[架构说明](docs/ARCHITECTURE.md#存储后端边界)。

本地和 S3 配置可以同时保留，启动只加载 `FOLIO_STORAGE_BACKEND` 指定的后端。切换存储时先停服，选择空目标目录／前缀，再执行：

```sh
./bin/folio -storage-migrate local s3
./bin/folio -storage-migrate s3 local
```

命令使用 `FOLIO_WORKSPACE`、`FOLIO_APP_DATA` 和 S3 配置，显示复制与校验进度；失败可重试。成功后将 `FOLIO_STORAGE_BACKEND` 改为目标后端再启动，源数据保留。旧布局需先完成下节迁移。

### 升级与备份

升级前保存或下载草稿和待上传文件，停服并备份工作区存储（local 目录或 S3 前缀）及 `app-data`，再替换二进制／镜像并重启。

旧布局首次升级时，按启动提示迁移（Windows 使用 `folio.exe`）：

```sh
./bin/folio -migrate-storage -workspace ./workspace -app-data ./app-data
```

回收站与分享快照迁入用户工作区的 `.folio/`，分享库合入 `app.db`，原件保留。`.folio` 是系统保留目录，如有同名用户目录请先改名。迁移失败可按报错处理后重试；回退须恢复迁移前的工作区和 `app-data` 副本。

离线重置管理员密码须停服并先备份，使用同一二进制与现有 `app-data`，密码通过私有普通文件提供，不用明文命令行参数：

```sh
./bin/folio -reset-password -app-data ./app-data -password-file /私有路径/new-password
```

宿主直接修改文件不会触发搜索更新或 SSE，需要时在搜索窗口重建索引，或重启服务后访问工作区；打开文档仍有版本核对与冲突保护。

## 参与项目

欢迎贡献代码、报告问题或提出功能建议。本项目基于 MIT 许可证开源。
如果 Folio 对你有帮助，欢迎点亮一个 Star。
