# 菠萝打字（typegame）

菠萝学堂旗下的打字练习平台，部署在 https://type.lzdogbro.top。

## 技术栈

- 前端：原生 HTML/CSS/JS（`index.html` + `game.js` + `game.css`）
- 后端：Python 标准库 `http.server`（`server.py`，端口 3001），负责静态文件、排行榜和登录代理

## 功能

- 打字游戏（难度选择、倒计时、分数）
- 排行榜（总榜 Top15 / 最近 30 天 Top15）
- 登录：接入 Casdoor 统一认证（与菠萝 OJ 同一套账号密码），站内弹窗登录，token 存 localStorage
- 上榜需登录，同一账号只保留最高分

## 部署

- 服务器：ali-dog，目录 `/www/wwwroot/typegame2.0`
- 启动：`start.sh`（不入库，内含 Casdoor client_secret，由部署时生成）
- nginx：`/saveScore`、`/getRankings`、`/api/` 反代到 127.0.0.1:3001，`/auth/callback` 回退到 index.html

## 本地

```bash
python3 server.py   # 端口 3001
```

Casdoor 配置通过环境变量注入：`CASDOOR_ENDPOINT`、`CASDOOR_CLIENT_ID`、`CASDOOR_CLIENT_SECRET`、`CASDOOR_REDIRECT_URI`。
