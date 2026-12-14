# WebXR Portal · 预览与上架

运行 `npm ci`、`npm run build`、`npm run preview`。开发版用 `npm run dev`。在支持 WebXR AR 与平面检测的浏览器中，从可信 HTTPS 页面点 **Enter AR**。普通浏览器可以先直接查看新展品，不必授权相机。

- **窗边客厅**：[SPZ](https://ar-portal.keithhe.com/?scene=window-room) / [GLB](https://ar-portal.keithhe.com/?scene=window-room-glb)。拖动环视，在窗边、钢琴间切换；AR 模式将门放在检测到的地面上，跨过门后展开房间。
- **Suturwraith**：[全身 SPZ](https://ar-portal.keithhe.com/?scene=suturwraith) / [全身 PLY](https://ar-portal.keithhe.com/?scene=suturwraith-ply)。拖动环绕，双指缩放。AR 直接在命中面上放置约 1.72 米高的人像，不套门框。
- 同一作品的格式切换保留当前视角。左上角回展厅；AR 内可切换场景和退出。点入后才请求选中的展品。链接仅接受目录中的键，不接受任意文件地址。

## 添加下一件

1. 确认公开范围，先在本地检查原始高斯文件的字段、方向、主体范围和比例。保留原始大文件在本地。当前加载器锁定 GaussianSplats3D 0.4.7，使用 gzip 封装的 SPZ v2，不加 HTTP Content-Encoding。用正面、侧面、回望验证压缩结果，不能仅修改后缀。
2. 上传获准展示的文件到资源域的独立键，封面为 `ar/spz/pic/<cover>.png`。用完整 GET 核对 SHA-256、类型、CORS 和文件大小，不覆盖别的资源。不要提交二进制模型或凭据。
3. 在 `src/exhibits.ts` 中登记卡片与格式。首个变体的键和卡片键相同。新资产需要自己的机位和摆放校准，不能直接套用这里的 Brush 变换或客厅入口。旧八景的入口保留在 HTML 与 XRManager 中。
4. 更新 `scripts/check-portal.py` 的预期路径及点数。安装 Python Playwright 并使用本机 Chrome，执行 `python scripts/check-portal.py http://localhost:4173/` 或指定已部署的预览域名。检查两种画幅的实际截图、格式切换、首屏请求、旧卡片、失败退回及正式域构建号。再在 AR 设备上核对地面放置、视差、门内外切换、退出重入；网页测试不等于真机测试。

## 当前版本的边界

客厅 SPZ 是按室内空间裁剪、配准并烘焙颜色的移动端预览，不保留原始高阶视角变化。客厅 GLB 为独立网格；普通网页只提供两处机位和环视，不包含原工程的键盘行走与碰撞。

人像使用第二次全身环绕的 `suturwraith_splat_full.ply` 原件和同源 `suturwraith-full.spz`，显示时过滤灰色背景。第一版环绕视频裁掉了头脚，不要从旧 PLY 重新压缩。换版时逐帧检查主体四边留白，再检查静止机位下 AR 切换两种格式、头发和双脚的轮廓。
