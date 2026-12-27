# 可选自托管：免费方案配置与验收

## 直接接入自己的 AI

**Windows 本机包。** 完整解压后双击“打开本机工效库.cmd”，即可在插件界面新增、修改和删除工效。保留打开的命令窗口直至编辑完毕。AI 的 MCP 连接使用“本地命令（stdio）”，命令选安装目录中的 `runtime/node.exe`，参数填同目录下 `src/guest-stdio.js` 的完整路径。已经使用旧版本机连接的用户，退出该连接、将新包解压至原位置、重新启动连接即可。

**从源码运行。** 使用 Node.js 24 和锁文件指定的 pnpm，在源码目录执行 `pnpm install --frozen-lockfile --prod --ignore-scripts`。运行 `pnpm catalog:local` 打开本机工效库，AI 连接命令可填系统的 `node` 和上述入口的完整路径。本机无须注册账号、配置环境变量或开通云服务。Windows 数据默认保存在 `%LOCALAPPDATA%\WorkforcePlanner\productivity.sqlite`。需要隔离测试库时，可在编辑器和 AI 进程中同时设置 `WORKFORCE_LOCAL_DATA_DIR` 为同一独立本机目录。

**团队共用地址。** 维护人升级云端到 0.20.0 后，成员选择 Streamable HTTP，填写团队的 HTTPS 地址（以 `/mcp` 结尾），访客认证方式选“无”。直接在 AI 对话里提交工程量、工期及施工条件即可。如需保存到个人历史或使用个人工效，再启用原有 OAuth 连接。

首次打开本机版即可使用随包的默认工效。此后的编辑只影响当前电脑和当前系统账户。云端访客读取公开工效。两种免登录模式都把测算结果返回当前会话。以下步骤供需要自行托管云端和账号功能的维护人使用。

## 1. 先注册账户

注册 [Neon](https://console.neon.tech/) 与 [Auth0](https://auth0.com/signup) 免费账号。接受条款、登录验证和授权由账户所有者完成。不要把数据库连接串、Client Secret、会话密钥或登录验证码发到聊天或提交到 Git。

## 2. Neon 独立数据库

新建单独的 Free 项目，不连接或导入原私有测试数据；选择与 Render 尽量接近的区域。在项目 Connect 面板取 PostgreSQL 连接串，保存为 Render 的 `DATABASE_URL`。可使用带 pooler 的连接地址；应用连接池最多 5 条连接，事务使用同一个客户端和事务级锁。连接的 TLS 验证不可关闭。

应用的 `pnpm migrate` 创建公共工效、个人工效覆盖、个人历史和每日保存计数四张表。0.21.6 另建试用账号的现场日报和照片表，使用同一数据库事务，原工效和历史保持不变。迁移只使用 `CREATE IF NOT EXISTS` 扩展结构，种子只插入缺失的公共默认工效（含用户授权的 111 条待补目录）；没有 HTTP 迁移入口，不清表、不改历史，也不会导入私人文件。生产数据库测试前备份；不通过删库、清表解决迁移问题。[Neon Node 指南](https://neon.com/docs/guides/node)

## 3. Auth0 网站登录

使用专用免费租户默认域名，不开自定义付费域名。新建 **Regular Web Application**，启用用于注册用户的连接。网站采用 Authorization Code + PKCE，服务器保存 Client Secret。

将实际 Render HTTPS 根地址记为 `PUBLIC_ORIGIN`。Blueprint 通过自引用 `RENDER_EXTERNAL_URL` 自动获取实际地址，不预先猜测域名。在 Auth0 网站应用中精确设置 Callback URL 为该地址加 `/callback`，例如 `https://workforce.example/callback`；不要使用通配符。当前退出只清除本网站会话，不触发全局 Auth0 退出，因此共享电脑切换账号时还应在登录页明确选择账号。

填写环境变量：`AUTH0_ISSUER_BASE_URL` 是租户 HTTPS 根地址，`AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET` 来自该网站应用。`SESSION_SECRET` 由 Render 随机生成，轮换会使既有网站会话失效。[Auth0 Express 指南](https://auth0.com/docs/quickstart/webapp/express)

## 4. Auth0 MCP 客户端授权

网站登录应用不等于 ChatGPT MCP 授权客户端；不要把网站 cookie 或网站 Client Secret 放进内嵌 HTML。

在租户注册独立 API，标识符设置为实际 `PUBLIC_ORIGIN` 加 `/mcp`，签名算法 RS256，添加权限 `workforce:read` 与 `workforce:write`。默认 `AUTH0_AUDIENCE` 就是该标识符；若另设标识符必须在 Render 同步配置，不能跳过 audience 校验。允许本应用所需的用户委托授权，避免要求并未配置的自定义角色规则。

为 MCP 启用 Auth0 的 **Resource Parameter Compatibility Profile**，使 OAuth `resource` 正确对应 API audience。若租户仍返回 userinfo audience 的不透明 token，先核对该开关和默认 audience，不降低 JWT 验证条件。[Auth0 MCP audience 排障](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0)

ChatGPT 客户端注册按最终插件创建界面的真实要求选择：支持预注册客户端时，新建单独的 OAuth 客户端，只登记界面显示的精确回调地址，并在安全配置区填写其 Client ID/Secret；若该发布路径要求动态注册，按 Auth0 MCP 文档配置 DCR 或受支持的 CIMD，并核对连接允许第三方应用使用、用户委托访问和授权 scopes。启用开放 DCR 会扩大客户端注册范围，不在本地改造时自动开启。两种方式不能以未经验证的示例地址代替实际回调。

资源地址为 `PUBLIC_ORIGIN/mcp`，公开元数据为 `PUBLIC_ORIGIN/.well-known/oauth-protected-resource`。游客可查公开工效、准备和生成方案。个人工效与历史仍要求本人授权，权限不足时返回 OAuth 提示。带有失效凭证的请求需要重新授权或改用无凭证的游客连接。[OpenAI 插件认证](https://developers.openai.com/plugins/build/auth)

管理员由 Render 中的 `ADMIN_SUBJECTS` 指定已验证 Auth0 用户的原始 sub，可逗号分隔；不填则无人可修改公共库。不得用邮箱或前端勾选框授权。两种客户端都必须映射到同一 Auth0 用户，才能在网页和 ChatGPT 看到同一份个人历史；使用两个不同登录身份的记录不会自动合并。

## 5. Render 免费 Web 服务

仅管理本仓库的新服务，不改私有服务或原隧道。候选 `render.yaml` 明确 `plan: free`、关闭自动部署；不创建 Render 数据库、磁盘、worker、付费预部署任务或预览环境。部署前核对服务名未被其他资源占用。

构建采用锁文件和禁用安装脚本，先进行发布预检。免费计划没有 pre-deploy，因此启动命令显式先运行幂等迁移，再启动公开 HTTP 服务。进程监听 Render 的 `PORT` 和 `0.0.0.0`。`/health` 是不唤醒外部数据库的进程存活检查；`/ready` 另外检查数据库可用性，部署后两项都要验收。新建时 `sync:false` 请求安全填写必需变量；后续修改必须在服务 Environment 中保存并重新部署，不能认为改 YAML 空占位会更新既有密钥。[Blueprint 参考](https://render.com/docs/blueprint-spec)、[部署说明](https://render.com/docs/deploys)

渲染的四页 HTML 由服务器明确注入公开模式标识。不能直接用静态站点发布 `public/` 来替代此服务器，否则没有认证、数据库或账号隔离。

## 6. 每个自托管实例上线前的验收

1. Render 部署状态真实为 live，HTTPS `/health` 版本正确，`/ready` 成功；无数据库或密钥泄露日志。
2. 用无凭证的 MCP 连接从公开工效库完成一次测算并核对结果。再用两个不同个人账号分别完成网站及 MCP 登录，核验每人的个人工效和历史。
3. 账号 A 生成一条合成方案，B 无法列出、读取或删除它；伪造编号和角色不提升权限。
4. 公共默认工效对 A/B 均可读；A 修改或隐藏工效不影响 B 或公共默认值，两账号测算各自使用个人版本。测试后保留测试记录还是删自己的记录需明确决定，不触碰任何私有记录。
5. 同 requestId 重试只保存一条；资料变化使指纹失效；工效缺失时提示补充，不冒称完整方案。
6. 当前 ChatGPT 完成 prepare→确认条件→generate 流程，四页切换、原面板结果回填、柱状图和横道图缩放都可用。网页复制请求到同一公开插件也能找回原结果；不调用模型 API。
7. 注销/切换账号不闪现上一账号方案、比例或草稿；分别验收网页及内嵌宿主状态。
8. 如果另行决定向公众提供托管服务或提交平台目录，再确认数据公开范围、隐私政策、支持入口、数据删除说明与平台要求；本次 GitHub 开源不包含这项公开服务承诺。

数据库恢复与数据保留策略需在实际免费账户能力下复核；应用回滚不会回滚数据库。暂停公开服务不影响本机私有测试版。不得用同一私有数据库、密钥或本机隧道冒充独立公开版。
