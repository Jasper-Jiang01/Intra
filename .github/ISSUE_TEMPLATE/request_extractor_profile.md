---
name: "🧩 Request Dashboard Extractor Profile (求适配内部后台/监控页模板)"
about: "Share a sanitized HTML structure so Intra can support native allowlisted field extraction for your error console"
title: "[Profile Request] "
labels: ["extractor-profile", "good first issue"]
---

## Dashboard / Console Type
<!-- e.g. Self-hosted Sentry, Grafana Alerting, Alibaba SLS, Retool / Ant Design internal console -->

## Core Fields You Want Extracted (4–6 fields recommended)
- [ ] Error / Alert Type (`错误类型`)
- [ ] Error Message (`异常信息`)
- [ ] Release / Environment (`版本与环境`)
- [ ] Stack Trace / Log Snippet (`堆栈或关键日志`)
- [ ] Record Primary Key & Project/Tenant Anchor (`记录主键与项目锚点`)

## Sensitive Zones That Must Be Excluded
<!-- e.g. Request headers table, user phone/email sidebar, masked env variables -->

## Sanitized HTML Snippet (⚠️ Replace all real tokens, URLs, emails, and business names with fake values!)
```html
<!-- Paste minimal DOM hierarchy here -->
```
