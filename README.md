# Offer捕手

腾讯 AI-HR 训练营项目。面向实习和校招求职者，串起职业咨询、岗位筛选、简历与 JD 诊断、求职复盘和社区交流。

## 本地运行

需要 Node.js 20 或以上版本。

```bash
npm ci
npm run dev
```

复制 `.env.example` 为 `.env.local` 后填写所需变量。已有项目的 `VITE_SUPABASE_URL` 可以继续用，`SUPABASE_URL` 优先。密钥都由服务端读取。没有云端配置时，可以使用首页一键诊断和浏览器本地数据体验。

## 恢复原有数据库

1. 在 Supabase 项目控制台恢复原项目。在原项目的 SQL Editor 执行 [supabase_cloud_restore.sql](./supabase_cloud_restore.sql)。它为服务端增加逐字段同步和社区单条写入接口，保留原有三张表的数据，收回旧版的匿名业务表权限。旧 `supabase_migration.sql` 仅用于查看原型历史。
2. 在原项目的 API Keys 页面创建服务端 Secret key。将 Project URL 和 key 填到本地的 `SUPABASE_URL`、`SUPABASE_SECRET_KEY`。使用旧制 service_role key 时可改填 `SUPABASE_SERVICE_ROLE_KEY`。
3. 重启应用，用原用户名和密码登录。云端账号会加载原记录，旧密码哈希在成功验证后升级。云端简历、诊断、日志、咨询历史、收藏及公开社区互动可跨设备使用。

## 在线 AI

将新硅基流动密钥填入服务端变量 `AI_API_KEY`。默认模型为 `deepseek-ai/DeepSeek-V4-Flash`，可通过 `AI_MODEL` 修改。云端账号可使用流式职业咨询、简历解析、JD 诊断及改写、日志洞察。提交相应操作时，所提交的文本会通过服务端发送给硅基流动。原 `VITE_AI_API_KEY` 已停用，请轮换曾进入公开构建的密钥。

## 部署和数据库保活

```bash
npm run build
npm run preview
```

Vercel 使用仓库内 `api/offer/` 的 Node 服务端路由。将 `SUPABASE_URL`、`SUPABASE_SECRET_KEY`、`AI_API_KEY` 和 `AI_MODEL` 配置到 Production 环境，重新部署后生效。可选的 `OFFER_SESSION_SECRET` 用于独立管理签名密钥。Cloudflare Pages 的静态构建继续提供本地演示。

**Vercel 定时探测。** 在 Vercel Production 配置随机的 `CRON_SECRET`（建议 32 字节以上），重新部署。项目的 Cron Jobs 每天触发一次服务端健康请求。首次上线后可在 Cron Jobs 中手动触发，并确认 Logs 返回 HTTP 200 和 `{"ok":true}`。

**GitHub Actions 备用探测。** 默认分支上的 [Supabase availability check](./.github/workflows/keep-supabase-alive.yml) 每周一、三、五 11:27（北京时间）调用健康接口。到仓库 Settings → Secrets and variables → Actions 检查 `SUPABASE_URL` 和 `SUPABASE_ANON_KEY`，可用原 anon key 或当前 publishable key。然后从 Actions 页手动运行并确认日志出现 `Supabase health probe passed.`。定时任务无需写入业务表，只读取独立健康标记。公开仓库长期无活动时 GitHub 可能禁用计划任务，因此以 Vercel 为主，GitHub 作备用。Supabase 免费项目的暂停机制仍由平台管理。
