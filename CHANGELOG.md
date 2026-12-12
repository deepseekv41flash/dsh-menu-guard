# Changelog

## 0.1.0 — 2026-12-12

首个版本，针对上游 `deepseek-harness` discussion
[#14605](https://github.com/deepseek-ai/deepseek-harness/discussions/14605)。

- 注册 `exact` 路由 `/plugins`，接管 client-modules 的 combo 请求；仅当 query 里带
  `dsh-client-ui-primitives` 时才缓冲 bundle，其余请求原样流式直通。
- 通过 `clientModules.fetchBundle()` 取原始字节，把 portal `Menu` 锚点 effect 的两处
  无条件 `setExternalAnchor` 改写为带「同值不写」守卫的版本：
  - `{setExternalAnchor(null);return}` → `{if(externalAnchor!==null)setExternalAnchor(null);return}`
  - `const element=anchorRef.current;setExternalAnchor(element);` → `const element=anchorRef.current;if(element!==externalAnchor)setExternalAnchor(element);`
- 重写后的响应带 `cache-control: no-store`，并删除 `content-length` / `etag` /
  `last-modified` / `content-encoding`，避免旧缓存与长度错误。
- 上游修好后自动退化：片段匹配不到时返回原文，`reason` 变为 `already-guarded` 或
  `pattern-moved`（后者只 warn 一次）。
- 附带 `GET /menu-guard/status` JSON 计数端点，便于其他用户自查是否生效。
- 6 条单测覆盖：双处补丁、原文其余字节不变、幂等、无 Menu 直通、形状变动直通、
  空输入。
