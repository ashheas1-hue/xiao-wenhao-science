# 小问号科学屋

面向 **1–5 岁幼龄儿童** 的离线触控互动科普绘本应用（安卓优先 PWA，横屏平板最佳、兼容手机竖屏）。

## 目录结构

- `episodes/`：源单集互动科普 HTML（中文文件名，内置晓晓 MP3 配音，每集单独双击也可直接玩）
- `covers/`：可选自定义封面图（放 `<id>.png` 或 `<源文件名>.png` 即可覆盖默认绘本 SVG 封面）
- `app-shell/`：书架外壳、Service Worker 离线缓存、安卓 PWA 图标与统一桥接层
- `build_app.py`：零依赖 Python 构建脚本，扫描 `episodes/` 自动生成可部署的 `dist/`
- `publish.ps1`：Windows 一键构建 / 本地预览 / 推送 GitHub 脚本

## 边生产、边往里放（日常流程）

1. 在电脑上用 `toddler-why-science` Skill 生成新一集“为什么……”，自动存到 `episodes/`（已自带晓晓配音、元数据与绘本 SVG 封面）。
2. 在本目录运行一键发布：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Message "新增：为什么会打雷"
   ```
3. 几十秒自动部署完成后，安卓平板连着 Wi-Fi 打开桌面的 **《小问号科学屋》** 即可自动同步新集数；出门前可在右上角「🔒 家长 · 长按」里点 **【📥 一键离线全部集数】** 备齐离线内容。

## 本地快速预览

```powershell
powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Preview
```
然后在浏览器打开 `http://localhost:8080` 即可体验完整书架、护眼锁与联动播放。

## 首次上线到 GitHub（免费 HTTPS）

1. 在 GitHub 新建一个仓库（如 `xiao-wenhao-science`）。
2. 在本目录运行：
   ```powershell
   git init -b main
   git remote add origin https://github.com/<你的用户名>/xiao-wenhao-science.git
   powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Message "初次发布小问号科学屋"
   ```
3. **上线方式二选一**：
   - **腾讯云 EdgeOne Pages（国内安卓平板访问最快、免费支持私有仓库）**：在 EdgeOne Pages 绑定你的 GitHub 仓库，构建命令填 `python3 build_app.py`，输出目录填 `dist`。
   - **GitHub Pages（最省事，需公开仓库）**：在仓库 `Settings → Pages → Build and deployment → Source` 选择 **GitHub Actions**，推送后自动部署。
4. 用安卓平板的 **Chrome / Edge** 打开上线后的 HTTPS 网址，点菜单 **“安装应用 / 添加到主屏幕”** 即可作为全屏离线应用给宝宝玩。
