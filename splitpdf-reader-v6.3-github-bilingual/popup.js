const hint = document.getElementById("hint");

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isChatGptUrl(url = "") {
  try {
    const host = new URL(url).hostname;
    return host === "chatgpt.com" || host === "chat.openai.com";
  } catch {
    return false;
  }
}

document.getElementById("toggleCurrent").addEventListener("click", async () => {
  hint.textContent = "";
  const tab = await getActiveTab();
  if (!tab?.id || !isChatGptUrl(tab.url)) {
    hint.textContent = "当前标签页不是 ChatGPT。请先打开 ChatGPT 对话。";
    return;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "CPDF_TOGGLE_PANEL" });
    window.close();
  } catch {
    hint.textContent = "扩展尚未注入此页面。请刷新 ChatGPT 后再试。";
  }
});

document.getElementById("openChatGpt").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://chatgpt.com/" });
});
