# GitHub 发布检查清单

## 必查

- [ ] 全仓库搜索 `sk-`、`api_key`、`Authorization`、`Cookie`、`token`、`password`
- [ ] 删除测试 PDF、个人截图、聊天记录和本地绝对路径
- [ ] 检查 `manifest.json` 权限是否最小化
- [ ] 决定是否保留 `manifest.json` 的 `key` 字段
- [ ] 添加项目许可证
- [ ] 保留 `PDFJS_LICENSE`
- [ ] 添加非官方声明与商标声明
- [ ] 添加实际截图和演示 GIF

## 推荐仓库设置

- Repository name: `splitpdf-reader`
- Description: `Unofficial Chrome extension for split-view PDF reading and contextual text/image questions on ChatGPT Web, without using the OpenAI API.`
- Topics: `chrome-extension`, `pdf-reader`, `pdfjs`, `chatgpt`, `research-tools`, `manifest-v3`

## 首次提交示例

```bash
git init
git add .
git commit -m "feat: release SplitPDF Reader v6.3"
git branch -M main
git remote add origin https://github.com/<your-name>/splitpdf-reader.git
git push -u origin main
```
