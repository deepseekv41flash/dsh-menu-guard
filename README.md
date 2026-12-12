# dsh-menu-guard

> 把 DSH 客户端 `@deepseek-ai/dsh-client-ui-primitives` 里 portal `Menu` 的两个**无条件 setState** 在**传输层**改写成带守卫的版本，从根上掐掉 React 19 的 `#185`（Maximum update depth exceeded）重渲染环。

DSH（DeepSeek Harness）插件 · **零依赖** · **纯宿主半边** · **免构建** · **不改 `app.asar`** · MIT

**这是一个绕官方缺陷的临时补丁。** 对应上游 `deepseek-harness` discussion
[#14605](https://github.com/deepseek-ai/deepseek-harness/discussions/14605)；官方合入守卫后本插件会自动退化为直通，所以留着也无害。

English: [README-en.md](README-en.md)

---

## 它解决什么问题

0.2.3 alpha 线（实测 `0.2.3-alpha.4`，桌面端 `2.0.25-next`）里，每条对话行都挂着一个**关闭状态**的 portal `Menu`：

```js
const [externalAnchor, setExternalAnchor] = useState(null)

useEffect(() => {                       // ← 没有依赖数组
  if (!open || !portal || anchorRef === undefined) {
    setExternalAnchor(null)             // ← 每次渲染都写一次 state
    return
  }
  const element = anchorRef.current
  setExternalAnchor(element)            // ← 同上
  ...
})
```

每次流式提交都会重跑这些菜单的被动 effect，React 19 的 nested-update 计数一路爬过 50 就抛：

```
[session-controller] subscriber failed: Error: Minified React error #185
```

后果：日志刷屏；subscriber 的更新被丢弃，回合行可能停在「Called tools and ran code / Stopped」直到刷新页面（服务端其实早已正常收尾）。

**判别特征**——只在流式回合出现，空闲期严格为 0：

```
04:41  2 | 04:47  5 | 04:51  5 | 04:53  6
04:42  1 | 04:48  7 | 04:52  7 | 04:54  4
04:43  4 | 04:50  3
04:44  3
———— 04:54 -> 05:10 空闲 16 分钟：0 次 ————
05:10  3 | 05:11  1     （下一轮流式开始，立刻复现）
```

## 为什么一个插件能修

`Menu` **不在外壳 bundle 里**（`/assets/index-*.js` 由桌面壳从磁盘直出，插件碰不到），它属于 `dsh.client` 声明的客户端模块，被打进 client-modules 的**合并包（combo）**，由宿主（Host）通过 `/plugins` **前缀路由**提供。而：

1. 桌面壳的 `dsh-app://` 协议只把 `/`、`/index.html`、`/assets/*` 从磁盘直出，**其余请求全部带鉴权转发给 Host**；
2. 宿主的 webserver 匹配顺序是 **exact 表 → 最长 prefix**，且 `register()` 只在**同 `kind` + 同 `path`** 时抛重 —— core 用的是 `prefix:"/plugins"`，本插件注册 `exact:"/plugins"` 不冲突，且优先命中；
3. `clientModules.fetchBundle(request)` 是公开服务方法，插件可直接拿到原始 bundle 字节，无需回源。

于是插件的 resource 做三件事：拿到原始 combo → 只替换那两个 setter → 原样返回（`cache-control: no-store`）。

**不改磁盘、不改 `app.asar`，桌面端更新不会被覆盖**；combo 里没有 `Menu` 时（bootstrap/其它批次）直接流式直通，不缓冲。

## 安装

profile 里以 link 依赖 + bundle 装配（本机示例，`profiles/desktop`）：

```json
{
  "dependencies": { "dsh-menu-guard": "link:C:/Users/Admin/dsh-menu-guard" },
  "dsh": { "profile": { "bundles": [ "dsh-menu-guard" ] } }
}
```

再建 `node_modules/dsh-menu-guard` 指向该目录的 junction，重启（或热重载）即可。

也可以不用 link，作为普通本地包放进 profile 后，手写进 profile 自己的 `cordis.patch.yml`：

```yaml
- insert:
    - id: menu-guard
      name: dsh-menu-guard
```

装好后的宿主日志应出现：

```
menu-guard: combo route /plugins claimed; status at /menu-guard/status
```

## ⚠️ 首次安装要硬刷新一次

原始 combo 的响应头是 `public, max-age=31536000, immutable`，浏览器手里很可能已经缓存了**未打补丁**的那份，普通刷新不会重新请求。装好后按一次 **Ctrl+Shift+R**（或 DevTools → Disable cache 后刷新）；本插件返回的响应一律带 `no-store`，之后就不再需要。

## 在 DSH NEXT 里让改动生效：点「热重载」

桌面端菜单里的 **热重载 / Hot Reload**（`app.asar/lib/main.js` 的 `action("热重载", "reload")`）是两阶段的，正好够用：

1. `runtime.hotReload()` —— 宿主侧 reconcile（日志 `[host] hot-reload.start` → `hot-reload.complete {applied,warnings,pendingCount}`）；
2. `reloadMain()` —— 紧接着整页重载渲染进程（日志 `[renderer] renderer.navigation {"cause":"reload"}` → `renderer.ready`）。

实测（2026-12-12，`2.0.25-next`）：`applied:true`、`durationMs:455`、`pendingCount:0`，唯一 warning 是页面重载瞬间的 `read ECONNRESET`（SSE 断开），属正常噪音。因为本插件的响应带 `no-store`，这一步会**重新拉取**打过补丁的 combo——可用 `/menu-guard/status` 的 `target` 计数是否 +1 来确认。

> 注意：这一步的页面重载是**普通 reload**，不会绕过 HTTP 缓存。所以只有「首次安装」需要硬刷新；之后每次点「热重载」都能拿到最新版本。

如果某次「热重载」后 `#185` 又出现，先看 `/menu-guard/status`：`target` 没涨说明页面没重新拉 combo；`target` 涨了但 `patched` 没涨说明片段形状变了（`reason` 会是 `pattern-moved` 或 `already-guarded`）。

## 验证

```bash
curl -s http://127.0.0.1:57309/menu-guard/status
```

```json
{ "version": 1, "requests": 6, "target": 2, "patched": 2, "reason": "clear+publish", "lastPatchedBytes": 6698750 }
```

- `patched` 每请求一次带 `Menu` 的 combo 就 +1；
- 打补丁后跑一轮**带工具行**的长流式回合，日志里的 `React error #185` 应从「每分钟若干次」降到 **0**（历史行不算，按时间戳比对）；
- `reason` 取值为 `clear+publish`（补了两处）、`already-guarded`（上游已修）、`pattern-moved`（片段变了，直通并在日志里 warn 一次）、`no-menu`（该 combo 不含 Menu）。

## 配置

```yaml
- insert:
    - id: menu-guard
      name: dsh-menu-guard
      config:
        enabled: true       # false = 不注册任何路由
        statusRoute: true   # 关掉 /menu-guard/status
        log: true           # 首次打补丁打一条 info，片段变动时 warn 一次
```

## 卸载 / 回滚

- 从 `dsh.profile.bundles` 与 `dependencies` 里删掉本包（或把 `enabled` 设为 `false`），重载即可 —— `/plugins` 立刻回到 core 的 prefix 路由；
- 卸载后建议再硬刷新一次，让浏览器丢掉打过补丁的那份缓存。

## 局限与风险

| 项 | 说明 |
|---|---|
| 依赖压缩后的字符串形状 | 只认 `{setExternalAnchor(null);return}` 与 `const element=anchorRef.current;setExternalAnchor(element);` 两个片段；形状变了就**直通**（`pattern-moved` + 一条 warn），不会产出坏 JS |
| 只覆盖 combo | exact 路由只命中 pathname 恰为 `/plugins` 的合并包；`/plugins/<id>/client.js` 这类 chunk 仍走 core 的 prefix 路由 |
| 与未来内核冲突 | 若上游把 `/plugins` 改成 exact 路由，本插件注册会抛重而失效（日志可见），属可观测失败 |
| 不是根治 | 上游合入守卫后本插件自动变成 no-op，可留作保险，也可直接卸掉 |

## 相关

- 上游讨论：<https://github.com/deepseek-ai/deepseek-harness/discussions/14605>
- 同作者的其他 DSH 插件：<https://github.com/deepseekv41flash?tab=repositories>
