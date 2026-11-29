# 兰影馆

[@alanhuqi](https://x.com/alanhuqi) 的个人 AI 人像展厅。

提示词来自作者在 X 上的原帖或自回；未能取到的会在页面如实标明。

## 分享单幅作品

展厅里的「复制链接」和「分享到 X」使用每幅作品的固定地址，例如：

`https://alanhuqi.github.io/w/001/`

这些页面是静态 HTML，打开即可看到作品，并带有 Open Graph 与 Twitter Card（`summary_large_image`）。发到 X 时，预览图和标题来自页面里的标签；地址形如 `/#116` 的片段不会被 X 的抓取程序读取。

`w/` 由脚本根据 `works.js` 生成。新增或修改作品后，在仓库根目录执行：

```bash
node scripts/build-shares.js
```

只检查已生成的页面是否与 `works.js` 一致、且不改文件：

```bash
node scripts/build-shares.js --check
```

根目录的 `.nojekyll` 让 GitHub Pages 按原样发布这些 HTML。`works.js` 需保持 `window.WORKS` 赋值。
