# GitHub Publishing Checklist

## Required checks

- [ ] Search the repository for `sk-`, `api_key`, `Authorization`, `Cookie`, `token`, `password`, and local absolute paths
- [ ] Remove test PDFs, personal screenshots, chat records, and debug files
- [ ] Verify that `manifest.json` uses the minimum necessary permissions
- [ ] Decide whether to keep the fixed `key` field in `manifest.json`
- [ ] Add a project license
- [ ] Keep `PDFJS_LICENSE`
- [ ] Keep the unofficial-project and trademark notices
- [ ] Add real screenshots and a demonstration GIF

## Suggested repository settings

- Repository name: `splitpdf-reader`
- Description: `Unofficial Chrome extension for split-view PDF reading and contextual text/image questions on ChatGPT Web, without using the OpenAI API.`
- Topics: `chrome-extension`, `pdf-reader`, `pdfjs`, `chatgpt`, `research-tools`, `manifest-v3`

## First commit example

```bash
git init
git add .
git commit -m "feat: release SplitPDF Reader v6.3"
git branch -M main
git remote add origin https://github.com/<your-name>/splitpdf-reader.git
git push -u origin main
```
