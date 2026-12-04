# 兰影馆

[@alanhuqi](https://x.com/alanhuqi) 的个人 AI 人像展厅。

提示词来自作者在 X 上的原帖或自回；未能取到的会在页面如实标明。

## 分享单幅作品

展厅里的「复制链接」和「分享到 X」使用每幅作品的固定地址，例如：

`https://alanhuqi.github.io/w/001/`

这些页面是静态 HTML，打开即可看到作品，并带有 Open Graph 与 Twitter Card（`summary_large_image`）。发到 X 时，预览图和标题来自页面里的标签；地址形如 `/#116` 的片段不会被 X 的抓取程序读取。

作品页的分类与日期旁边会显示浏览次数，例如「浏览 12 次」。一部作品无论有几张图，只记一次，键是它的固定地址。在展厅灯箱里打开同一幅作品，记在同一条上。计数由页面脚本完成，不放置统计图片，因此只抓取链接、不运行脚本的预览不会把次数加一。计数暂时取不到时，这一截不显示，页面其余部分照常可用。

X 的大卡片大约是 1.91:1。直接把竖图交给它会裁掉画面上下。每幅作品另有一张 1200×630 的分享图：整幅原作按比例放进横图，不裁切，空出的位置用同一张图放大虚化后的画面补上。`og:image`、`og:image:secure_url` 和 `twitter:image` 指向这张横图。内容没变时文件仍是 `img/og/wNNN.jpg`；重新生成后字节若有变化，脚本会写成 `img/og/wNNN-` 加 8 位内容哈希，并删掉该作品原来的那张，好让 X 抓取新地址。作品页和展厅里显示的仍是 `img/` 里的原图。

`w/` 与 `img/og/` 由脚本根据 `works.js` 生成。同一脚本还会给首页引用的 `style.css`、`works.js`、`viewcount.js`、`app.js`，以及作品页实际加载的 `style.css`、`viewcount.js`，加上 `?v=` 文件内容哈希。改过这些文件后重新运行脚本即可，不必手改版本号。首次或换机器后先安装依赖，再在仓库根目录执行：

```bash
npm install
node scripts/build-shares.js
```

只检查已生成的页面和分享图是否与 `works.js` 一致、且不改文件：

```bash
node scripts/build-shares.js --check
```

根目录的 `.nojekyll` 让 GitHub Pages 按原样发布这些 HTML。`works.js` 需保持 `window.WORKS` 赋值。
