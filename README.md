[README.md](https://github.com/user-attachments/files/30145475/README.md)
# SplitPDF Reader

[English](README.md) | [简体中文](README.zh-CN.md)

> An unofficial Chrome extension for reading research papers and technical PDFs in a split view alongside ChatGPT Web, with contextual questions for text, figures, tables, and equations.

**Current version:** v6.3  
**Platform:** Chrome Manifest V3  
**OpenAI API key:** Not required

> [!IMPORTANT]
> SplitPDF Reader is an independent, unofficial third-party project. It is not affiliated with, sponsored by, or endorsed by OpenAI. ChatGPT is a trademark of OpenAI.

## Overview

SplitPDF Reader adds a local PDF reading panel to the left side of ChatGPT Web while keeping the native ChatGPT conversation on the right. You can read a paper and send the current page, a semantic text block, a figure, a table, or an equation to the active conversation without leaving the page.

The extension does not call the OpenAI API and does not require an API key. PDF rendering, text-layout analysis, semantic block reconstruction, and visual-region detection are performed primarily in the browser. Content is added to ChatGPT only after the user explicitly chooses an action such as **Ask**, **Ask Image**, or **Ask with Context**.

## Features

### Split-view PDF reading

- Open a local PDF beside the native ChatGPT Web interface
- Keep the current ChatGPT model, conversation, and history
- Resize both panes with a draggable divider
- Use linked or independent zoom controls
- Fit PDF pages to width, jump to pages, and scroll each pane independently
- Restore the original ChatGPT layout with an emergency shortcut

### Semantic text reading

- Reconstruct words, lines, sentences, paragraphs, and list items from PDF text coordinates
- Detect headings, body text, captions, lists, and multi-column layouts
- Highlight semantic blocks on hover
- Explain, translate, summarize, copy, or ask about selected content
- Run layout analysis in a Web Worker to reduce page blocking
- Cache parsed results in IndexedDB for faster reopening

### Figures, tables, and equations

- Detect diagrams, experimental plots, tables, and equation regions
- Merge adjacent subfigures into a complete figure when possible
- Extend table regions to include missing headers, rows, footers, and captions
- Select individual equations instead of treating an entire equation group as one table
- Crop visual regions at high resolution
- Ask about an image, table, equation, or the visual region together with nearby text
- Enter a custom question or analysis focus before attaching the crop
- Fall back to copying the image and filling the prompt if automatic attachment fails

## Screenshots

Create a `docs/images/` directory and add screenshots such as:

1. Split-view reading interface
2. Semantic text hover and actions
3. Figure or diagram question
4. Complete-table detection
5. Individual equation selection

Then reference them here:

```md
![Split view](docs/images/split-view.png)
![Ask about a figure](docs/images/ask-image.png)
```

## Installation

### Install from source

1. Download or clone this repository.
2. Open Chrome and navigate to:

   ```text
   chrome://extensions
   ```

3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the project directory containing `manifest.json`.
6. Refresh any already-open ChatGPT tabs.

> Do not enable multiple versions of the extension at the same time. Their content scripts may conflict.

## Usage

### Open the split PDF reader

1. Select or drag a PDF into a ChatGPT conversation as usual.
2. The extension reads the same local file and opens it in the left pane.
3. For PDFs that were uploaded in an older conversation, select the same local file again in the PDF panel if automatic access is unavailable. This local selection is used only for display and analysis.

### Ask about text

1. Move the pointer over a heading, sentence, paragraph, or list item.
2. Wait for the semantic region to be highlighted.
3. Choose **Explain**, **Translate**, **Summarize**, **Copy**, or **Ask**.
4. The generated prompt is inserted into the ChatGPT input box. Review it and send it manually.

### Ask about a figure, table, or equation

1. Move the pointer over the target visual region.
2. Wait for the detected region outline to appear.
3. Choose **Ask Image**, **Ask Table**, **Ask Equation**, or **Ask with Context**.
4. Enter your own question or focus, for example:

   ```text
   Compare RIPRAG with PoisonedRAG under complex retrieval settings.
   Explain whether the advantage remains stable across target models.
   ```

5. The extension crops the region, attempts to attach it, and fills the prompt.
6. Review the ChatGPT input box and send the message manually.

## Permissions

The current `manifest.json` requests the following permissions:

| Permission | Purpose |
|---|---|
| `storage` | Save layout, zoom, feature toggles, and local state |
| `activeTab` | Interact with the active ChatGPT tab |
| `tabs` | Open or locate related pages |
| `clipboardWrite` | Copy cropped images when automatic attachment fails |
| `chatgpt.com` / `chat.openai.com` | Inject the split-view interface into supported ChatGPT pages |

## Privacy

- No OpenAI API key is required.
- The project has no custom backend server.
- PDF rendering, semantic parsing, and visual-region analysis are performed primarily in the browser.
- Selected text, page numbers, captions, or cropped images are inserted into the active ChatGPT conversation only after an explicit user action.
- As with any browser extension, review the source code and `manifest.json` before installation.

## Project structure

```text
.
├── manifest.json          # Chrome Manifest V3 configuration
├── content.js             # ChatGPT page injection, layout, and input integration
├── content.css            # Split-view layout and ChatGPT page adaptation
├── reader.html            # PDF reader page
├── reader.js              # Rendering, semantic interactions, cropping, and actions
├── reader.css             # Reader styles
├── semantic-worker.js     # Text-layout and semantic parsing worker
├── visual-worker.js       # Figure, table, and equation detection worker
├── popup.html             # Extension popup
├── popup.js
├── popup.css
├── lib/                   # PDF.js runtime files
├── icons/                 # Extension icons
└── PDFJS_LICENSE          # Third-party PDF.js license
```

## Architecture

```text
Local PDF
   │
   ├── PDF.js rendering
   ├── semantic-worker.js
   │      └── words / lines / sentences / paragraphs / lists / captions
   ├── visual-worker.js
   │      └── figures / tables / equations / diagrams
   └── IndexedDB cache
          │
          ▼
Hover over a semantic or visual region
          │
          ▼
Generate prompt + optionally crop image
          │
          ▼
Insert into the active ChatGPT conversation
```

## Current limitations

- ChatGPT Web DOM changes may require updates to input-box or attachment selectors.
- Automatic image attachment depends on the current ChatGPT Web interface and may not work for every account or UI version.
- Scanned PDFs are not supported reliably because OCR is not included yet.
- Multi-page tables and figures are not automatically stitched together.
- Complex matrices, rotated equations, and deeply nested tables may be detected incorrectly.
- Closely positioned but semantically separate images may be merged into one visual group.
- This is a research prototype and developer preview, not a production-critical tool.

## Emergency recovery

If the page layout becomes unusable, press:

```text
Alt + Shift + P
```

The extension will close the PDF panel and attempt to restore the original ChatGPT layout.

## Local development

No build step is required.

After editing the source:

1. Open `chrome://extensions`.
2. Find SplitPDF Reader.
3. Click **Reload**.
4. Refresh the ChatGPT tab.

Suggested debugging locations:

- ChatGPT page: standard browser DevTools
- Extension popup: inspect the popup from the extension details page
- PDF reader: locate the injected iframe and switch DevTools to its execution context

## Before publishing to GitHub

- [ ] Remove test PDFs, private screenshots, chat content, and debug logs
- [ ] Search for API keys, cookies, access tokens, passwords, and local absolute paths
- [ ] Review whether every permission in `manifest.json` is necessary
- [ ] Decide whether to remove the fixed extension `key` from `manifest.json`
- [ ] Add a project license such as MIT, Apache-2.0, or GPL-3.0
- [ ] Keep `PDFJS_LICENSE`
- [ ] Keep the unofficial-project and trademark notices
- [ ] Avoid OpenAI logos or wording that implies official endorsement
- [ ] Add real screenshots and a demonstration GIF
- [ ] Create a GitHub Release and attach the installable ZIP

## Roadmap

- [ ] OCR support for scanned PDFs
- [ ] Multi-page table and figure stitching
- [ ] More reliable table extraction and CSV export
- [ ] Equation-to-LaTeX conversion
- [ ] Table of contents and section navigation
- [ ] In-document search and citation jumps
- [ ] Multilingual user interface
- [ ] Firefox support
- [ ] Automated regression tests

## Contributing

Issues and pull requests are welcome. A useful bug report should include:

- Chrome version
- Screenshot of the ChatGPT interface
- PDF type: text-based or scanned
- Affected page number
- Console errors
- Reproduction steps

Do not upload PDFs containing private, confidential, or copyright-restricted material.

## Third-party components

This project includes Mozilla PDF.js. See:

```text
PDFJS_LICENSE
```

## License

The repository does not yet include a license for the SplitPDF Reader source code. Before publishing, choose a license that matches how you want others to use, modify, and redistribute the project.

MIT is a common option when broad reuse and modification are desired while retaining copyright and warranty disclaimers. Review the license terms before making a final choice.

## Trademark notice

OpenAI, ChatGPT, and related marks are trademarks of OpenAI. SplitPDF Reader is an independent, unofficial open-source project and is not sponsored, endorsed, or approved by OpenAI.
