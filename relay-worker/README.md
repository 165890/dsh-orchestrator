# dsh-tribrain 免费反馈与匿名指标中转服务（Cloudflare Workers）

只需一个免费的 Cloudflare 账号，5 分钟即可部署自己的免登录反馈收集与匿名指标聚合接口（每天免费 10 万次请求，足够个人开源插件使用）。

## 1. 部署步骤

1. 在本地进入本目录并安装 Wrangler：
   ```bash
   cd relay-worker
   npx wrangler login
   ```
2. 创建 KV 命名空间用于保存脱敏统计：
   ```bash
   npx wrangler kv namespace create TELEMETRY_KV
   ```
   把输出的 `id` 填进 `wrangler.toml` 的 `[[kv_namespaces]]` 段落并取消注释。
3. 设置密钥（按需）：
   ```bash
   # 用于自动把用户反馈转成 GitHub Issue（需要 repo/issues 写权限的 Fine-grained PAT）
   npx wrangler secret put GITHUB_TOKEN

   # 用于你本人查询 GET /stats 聚合面板
   npx wrangler secret put STATS_TOKEN

   # 可选：飞书机器人 Webhook，收到用户反馈时秒级推送到手机
   npx wrangler secret put FEISHU_WEBHOOK
   ```
4. 部署：
   ```bash
   npx wrangler deploy
   ```
   部署完成后会得到类似 `https://dsh-tribrain-relay.<your-subdomain>.workers.dev` 的地址。

## 2. 接入插件

- **方式 A（自己先测试）**：在 DSH「设置 → Orchestrator → 反馈与体验改进」里把地址填进「自定义中转接口」，即可直接点「直接提交反馈」或开启匿名上报测试。
- **方式 B（给所有用户默认可用）**：把地址写进插件根目录 `telemetry.js` 的 `DEFAULT_FEEDBACK_ENDPOINT` 后发布新版即可。

## 3. 查看聚合统计

```bash
curl -H "Authorization: Bearer <你的 STATS_TOKEN>" "https://<你的-worker-域名>/stats?days=7"
```
