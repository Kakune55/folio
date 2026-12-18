# Folio 文档

第一次使用？可以先[在线试用](https://demo.folio.128bit.cc)，或按[快速开始](../README.md#快速开始)在本机运行。

## 使用与部署

- [使用指南](GUIDE.md)：[查找文件](GUIDE.md#查找文件)、[标注图片](GUIDE.md#标注图片)、[处理保存冲突](GUIDE.md#保存冲突与恢复)、[分享笔记](GUIDE.md#分享笔记)。
- [部署与运维](DEPLOY.md)：[配置 HTTPS](DEPLOY.md#https-与反向代理)、[环境变量](DEPLOY.md#配置)、[迁移到 S3](DEPLOY.md#s3-工作区)、[升级与备份](DEPLOY.md#升级与备份)。

## 接入其他工具

- 写脚本或开发客户端：从[创建令牌](APPLICATION_API.md#连接与授权)开始，修改文件前先看[读取与安全修改](APPLICATION_API.md#读取与安全修改)。
- 配置 Agent：[连接 MCP](APPLICATION_API.md#agent-接入) · [给 Agent 的操作说明](../backend/internal/httpapi/AGENT.md)。
- 查请求字段、响应和权限：[OpenAPI](../backend/internal/httpapi/openapi.json)。也可以登录自己的站点，打开 `/api-docs`。

## 参与开发

| 想了解什么 | 从哪里开始 |
| --- | --- |
| 已有功能、限制和待办 | [产品规范](development/SPEC.md) |
| 页面布局、快捷键、编辑与错误反馈 | [视觉与交互规范](development/DESIGN.md) |
| 模块分工、数据存放和保存流程 | [架构说明](development/ARCHITECTURE.md) |
| 浏览器接口、条件写入、错误码和事件通知 | [HTTP 接口协议](development/API.md) |
| 测试命令、回归场景和平台限制 | [测试指南](development/TESTPLAN.md) |
