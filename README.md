# Folio

[![Release](https://img.shields.io/github/v/release/Kakune55/folio?style=flat-square)](https://github.com/Kakune55/folio/releases)
[![Docker Pulls](https://img.shields.io/docker/pulls/kakune55/folio?style=flat-square&logo=docker)](https://hub.docker.com/r/kakune55/folio)
[![Stars](https://img.shields.io/github/stars/Kakune55/folio?style=flat-square&logo=github)](https://github.com/Kakune55/folio)
[![License](https://img.shields.io/github/license/Kakune55/folio?style=flat-square)](LICENSE)

Folio 是一个可以自己部署的在线编辑器。打开浏览器就能写 Markdown、改代码、查文件。

默认情况下，笔记和附件就放在服务器的 `workspace/` 目录里。Markdown 里用相对路径引用图片，图片放在哪个目录由你决定。哪天想换个编辑器，直接把目录拷走就行，不用导出。

[在线试用](https://demo.folio.128bit.cc)（账号和密码都是 `folio`，配额 100 MiB） · [快速开始](#快速开始) · [使用指南](docs/GUIDE.md) · [全部文档](docs/README.md)

## 功能

- **编辑**：用标签页同时打开多个文件。写 Markdown 时可以在实时预览和源码之间切换，两种模式下编辑的都是原文。其他 UTF-8 文本也能用源码模式编辑。
- **文件管理**：在文件树里新建、重命名、移动、上传或下载文件。误删的文件可以从回收站找回。
- **搜索**：在同一个搜索框里查文件名和正文。
- **分享**：生成只读链接，按需设置密码、有效期和访问次数。对方在同一站点有账号的话，还能把文件存到自己的工作区。
- **脚本和 Agent**：脚本可以通过 [REST API](docs/APPLICATION_API.md) 管理文件、搜索、分享和操作回收站。Agent 可以通过 [MCP 接入](docs/APPLICATION_API.md#agent-接入)。

## 快速开始

Folio 是单个可执行文件，内置前端资源。选择下面任意一种方式运行；首次启动会自动生成管理员密码。

### 二进制

从 [GitHub Releases](https://github.com/Kakune55/folio/releases) 下载对应平台的压缩包（Linux amd64／arm64／armv7，Windows amd64／arm64），解压得到 `folio`（Windows 为 `folio.exe`），并用同名的 `.sha256` 文件校验。

```sh
tar -xzf folio_1.3.1_linux-amd64.tar.gz
./folio
```

打开 <http://127.0.0.1:8080> 登录。默认情况下，数据和正文分别写入当前目录的 `app-data/` 与 `workspace/`。首次生成的管理员密码在 `app-data/initial-password`，账号为 `admin`。

### Docker

下载 [docker-compose.yml](docker-compose.yml)，把 `FOLIO_ORIGIN` 改成实际访问地址，在文件所在目录运行：

```sh
docker compose up -d
```

通过 HTTPS 反向代理访问宿主机的 `16111` 端口，不要把这个端口直接暴露到公网。首次登录使用 `admin`，密码见 `./app-data/initial-password`。

### 从源码运行

需要 Node.js 22.12+、npm、Go 1.27+ 和 Python 3。

```sh
make install
make run
```

访问 <http://127.0.0.1:8080>。开发时可在两个终端分别运行 `make api` 和 `make dev`，访问 <http://127.0.0.1:5173>，`/api` 代理到 8080。`make build` 会把前端嵌入并输出 `bin/folio`。

## 部署与运维

- [HTTPS 与反向代理](docs/DEPLOY.md#https-与反向代理) · [Docker 配置](docs/DEPLOY.md#docker) · [环境变量](docs/DEPLOY.md#配置)
- [S3 工作区与存储迁移](docs/DEPLOY.md#s3-工作区) · [升级与备份](docs/DEPLOY.md#升级与备份) · [重置管理员密码](docs/DEPLOY.md#重置管理员密码)

## 参与项目

遇到问题或有功能建议，可以[提 Issue](https://github.com/Kakune55/folio/issues)，也欢迎直接提交 PR。

Folio 使用 [MIT 许可证](LICENSE)。
