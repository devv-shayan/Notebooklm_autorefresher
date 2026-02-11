(() => {
  const EXTENSION_ID = "notebooklm-web-source-refresher";
  const URL_REGEX = /https?:\/\/[\w.-]+(?:\/[\w\-./?%&=+#:]*)?/gi;

  if (window.__notebookLmWebRefresherLoaded) {
    return;
  }
  window.__notebookLmWebRefresherLoaded = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function getAllSourceCards() {
    const selectors = [
      "[data-testid*='source']",
      "[class*='source']",
      "article",
      "section"
    ];

    const cards = new Set();
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        if (!(node instanceof HTMLElement)) {
          return;
        }

        const text = node.innerText || "";
        if (URL_REGEX.test(text)) {
          cards.add(node);
        }
      });
    }

    return [...cards];
  }

  function extractWebUrls() {
    const urls = new Set();
    const cards = getAllSourceCards();

    for (const card of cards) {
      const text = card.innerText || "";
      const matches = text.match(URL_REGEX) || [];

      for (const match of matches) {
        try {
          const parsed = new URL(match);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            urls.add(parsed.href);
          }
        } catch {
          // Ignore malformed URLs extracted from UI text.
        }
      }
    }

    return [...urls];
  }

  function findClickable(element, phrases) {
    const candidates = [
      ...element.querySelectorAll("button, [role='button'], [aria-label], [title]")
    ];

    return candidates.find((candidate) => {
      const text = [
        candidate.innerText,
        candidate.getAttribute("aria-label"),
        candidate.getAttribute("title")
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return phrases.some((phrase) => text.includes(phrase));
    });
  }

  async function removeSourceCard(card) {
    const menuButton = findClickable(card, ["more", "menu", "options", "actions"]);
    if (menuButton) {
      menuButton.click();
      await sleep(200);
      const deleteAction = [...document.querySelectorAll("button, [role='menuitem'], [role='button']")].find((node) => {
        const text = (node.innerText || node.getAttribute("aria-label") || "").toLowerCase();
        return text.includes("remove") || text.includes("delete");
      });

      if (deleteAction instanceof HTMLElement) {
        deleteAction.click();
        await sleep(250);
      }
    }
  }

  async function clickAddSourceButton() {
    const button = [...document.querySelectorAll("button, [role='button']")].find((node) => {
      const text = (node.innerText || node.getAttribute("aria-label") || "").toLowerCase();
      return text.includes("add") && text.includes("source");
    });

    if (!(button instanceof HTMLElement)) {
      return false;
    }

    button.click();
    await sleep(250);
    return true;
  }

  async function reAddUrl(url) {
    const opened = await clickAddSourceButton();
    if (!opened) {
      return false;
    }

    const urlInput = [...document.querySelectorAll("input, textarea")].find((node) => {
      const labels = [
        node.getAttribute("placeholder") || "",
        node.getAttribute("aria-label") || ""
      ]
        .join(" ")
        .toLowerCase();

      return labels.includes("url") || labels.includes("link") || labels.includes("website");
    });

    if (!(urlInput instanceof HTMLInputElement || urlInput instanceof HTMLTextAreaElement)) {
      return false;
    }

    urlInput.focus();
    urlInput.value = url;
    urlInput.dispatchEvent(new Event("input", { bubbles: true }));

    const importButton = [...document.querySelectorAll("button, [role='button']")].find((node) => {
      const text = (node.innerText || node.getAttribute("aria-label") || "").toLowerCase();
      return text.includes("insert") || text.includes("import") || text.includes("add");
    });

    if (!(importButton instanceof HTMLElement)) {
      return false;
    }

    importButton.click();
    await sleep(350);
    return true;
  }

  async function refreshAllWebSources(log) {
    const urls = extractWebUrls();

    if (urls.length === 0) {
      log("No web URLs found in the current source list.");
      return;
    }

    log(`Found ${urls.length} web source(s). Attempting refresh...`);

    const cards = getAllSourceCards();
    for (const card of cards) {
      await removeSourceCard(card);
    }

    let successCount = 0;
    for (const url of urls) {
      const success = await reAddUrl(url);
      if (success) {
        successCount += 1;
        log(`Re-added: ${url}`);
      } else {
        log(`Failed to re-add automatically: ${url}`);
      }
      await sleep(300);
    }

    log(`Refresh complete. ${successCount}/${urls.length} sources were re-added.`);
  }

  function mountPanel() {
    if (document.getElementById(EXTENSION_ID)) {
      return;
    }

    const root = document.createElement("div");
    root.id = EXTENSION_ID;
    root.innerHTML = `
      <div class="nwsr-panel">
        <h3>Web Source Refresher</h3>
        <button id="nwsr-refresh-btn" type="button">Refresh web sources</button>
        <p class="nwsr-hint">Re-adds detected URL sources to force a fresh NotebookLM scrape.</p>
        <pre id="nwsr-log" aria-live="polite">Ready.</pre>
      </div>
    `;

    document.body.appendChild(root);

    const logElement = root.querySelector("#nwsr-log");
    const refreshButton = root.querySelector("#nwsr-refresh-btn");

    const log = (message) => {
      if (!(logElement instanceof HTMLElement)) {
        return;
      }
      const now = new Date().toLocaleTimeString();
      logElement.textContent = `[${now}] ${message}\n${logElement.textContent}`;
    };

    if (refreshButton instanceof HTMLButtonElement) {
      refreshButton.addEventListener("click", async () => {
        refreshButton.disabled = true;
        try {
          await refreshAllWebSources(log);
        } finally {
          refreshButton.disabled = false;
        }
      });
    }
  }

  const observer = new MutationObserver(() => {
    if (document.body) {
      mountPanel();
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });

  if (document.readyState === "complete" || document.readyState === "interactive") {
    mountPanel();
  } else {
    window.addEventListener("DOMContentLoaded", mountPanel, { once: true });
  }
})();
