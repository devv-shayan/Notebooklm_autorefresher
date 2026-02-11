(() => {
  const EXTENSION_ID = "notebooklm-web-source-refresher";
  const SNAPSHOT_KEY = "nwsr:lastDetectedUrls";
  const ABSOLUTE_URL_REGEX = /https?:\/\/[^\s<>"')\]]+/gi;
  const DOMAIN_URL_REGEX = /\b(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})(?:\/[^\s<>"')\]]*)?/gi;
  const WEB_SCHEMES = new Set(["http:", "https:"]);
  const BLOCKED_HOSTS = new Set(["accounts.google.com", "notebooklm.google.com"]);
  const URL_LIKE_ATTRIBUTE_NAME_REGEX = /^(href|src|cite|action|formaction|poster|content|title|aria-label|data-(?:url|href|src|link|source|target|content|raw-url|canonical-url|resolved-url|value|text))$/i;
  const MAX_ATTRIBUTE_NODES_PER_CARD = 50;
  const MAX_CANDIDATE_CARDS = 60;
  const MAX_REFRESH_SOURCES = 20;

  if (window.__notebookLmWebRefresherLoaded) {
    return;
  }
  window.__notebookLmWebRefresherLoaded = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function saveUrlSnapshot(urls) {
    if (!Array.isArray(urls) || urls.length === 0) {
      return;
    }

    try {
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(urls));
    } catch {
      // Ignore storage failures in restricted browsing contexts.
    }
  }

  function loadUrlSnapshot() {
    try {
      const raw = localStorage.getItem(SNAPSHOT_KEY);
      if (!raw) {
        return [];
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed
        .map((value) => normalizeUrl(String(value || "")))
        .filter((value) => value && isLikelyWebSourceUrl(value));
    } catch {
      return [];
    }
  }

  function isElementVisible(element) {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function nodeLabel(node) {
    if (!(node instanceof HTMLElement)) {
      return "";
    }

    return [
      node.innerText,
      node.getAttribute("aria-label"),
      node.getAttribute("title"),
      node.getAttribute("placeholder")
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }

  function getDomDepth(node) {
    let depth = 0;
    let current = node;
    while (current && current.parentElement) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  }

  function getElementCenter(element) {
    const rect = element.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    };
  }

  function distanceBetween(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function isIpv4Host(hostname) {
    const parts = hostname.split(".");
    if (parts.length !== 4) {
      return false;
    }
    return parts.every((part) => {
      if (!/^\d{1,3}$/.test(part)) {
        return false;
      }
      const value = Number(part);
      return value >= 0 && value <= 255;
    });
  }

  function isLikelyHostWithoutScheme(value) {
    if (typeof value !== "string") {
      return false;
    }

    const candidate = value.trim().toLowerCase();
    if (!candidate || /\s/.test(candidate)) {
      return false;
    }

    if (candidate === "localhost" || isIpv4Host(candidate)) {
      return true;
    }

    const hostname = candidate.split("/")[0].split("?")[0].split("#")[0];
    if (!hostname.includes(".")) {
      return false;
    }

    const labels = hostname.split(".");
    const tld = labels.at(-1) || "";
    if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/i.test(tld)) {
      return false;
    }

    return labels.every((label) => /^[a-z0-9-]{1,63}$/i.test(label) && !label.startsWith("-") && !label.endsWith("-"));
  }

  function hasAcceptableWebHost(parsedUrl) {
    const host = parsedUrl.hostname.toLowerCase();
    if (!host) {
      return false;
    }

    if (host === "localhost" || isIpv4Host(host)) {
      return true;
    }

    if (!host.includes(".")) {
      return false;
    }

    const labels = host.split(".");
    const tld = labels.at(-1) || "";
    if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/i.test(tld)) {
      return false;
    }

    return labels.every((label) => /^[a-z0-9-]{1,63}$/i.test(label) && !label.startsWith("-") && !label.endsWith("-"));
  }

  function normalizeUrl(value) {
    if (typeof value !== "string") {
      return null;
    }

    const trimmed = value
      .trim()
      .replace(/^[("'[\]]+/, "")
      .replace(/[.,;:!?'"`\])\]]+$/, "");

    if (!trimmed || /\s/.test(trimmed)) {
      return null;
    }

    let withScheme = trimmed;
    if (/^\/\//.test(withScheme)) {
      withScheme = `https:${withScheme}`;
    } else if (!/^https?:\/\//i.test(withScheme)) {
      if (!isLikelyHostWithoutScheme(withScheme)) {
        return null;
      }
      withScheme = `https://${withScheme}`;
    }

    try {
      const parsed = new URL(withScheme);
      if (!WEB_SCHEMES.has(parsed.protocol)) {
        return null;
      }
      if (!hasAcceptableWebHost(parsed)) {
        return null;
      }
      parsed.hash = "";
      return parsed.href;
    } catch {
      return null;
    }
  }

  function canonicalizeUrl(value) {
    const normalized = normalizeUrl(value);
    if (!normalized) {
      return null;
    }

    try {
      const parsed = new URL(normalized);
      const trimmedPath = parsed.pathname.replace(/\/+$/, "");
      const pathname = trimmedPath === "" ? "/" : trimmedPath;
      return `${parsed.origin}${pathname}${parsed.search}`;
    } catch {
      return null;
    }
  }

  function isBlockedNotebookUrl(value) {
    const normalized = normalizeUrl(value);
    if (!normalized) {
      return true;
    }

    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      if (BLOCKED_HOSTS.has(host)) {
        return true;
      }

      const path = parsed.pathname.toLowerCase();
      if (path.includes("signoutoptions")) {
        return true;
      }

      const search = parsed.search.toLowerCase();
      if (search.includes("continue=https://notebooklm.google.com")) {
        return true;
      }

      return false;
    } catch {
      return true;
    }
  }

  function urlsEquivalent(a, b) {
    const left = canonicalizeUrl(a);
    const right = canonicalizeUrl(b);
    return Boolean(left && right && left === right);
  }

  function extractUrlsFromText(text) {
    if (typeof text !== "string" || text.trim().length === 0) {
      return [];
    }

    const candidates = new Set();
    const absoluteMatches = text.match(ABSOLUTE_URL_REGEX) || [];
    const domainMatches = text.match(DOMAIN_URL_REGEX) || [];

    for (const match of [...absoluteMatches, ...domainMatches]) {
      const normalized = normalizeUrl(match);
      if (normalized) {
        candidates.add(normalized);
      }
    }

    return [...candidates];
  }

  function extractUrlsFromAttributeValue(value) {
    if (typeof value !== "string" || value.trim().length === 0) {
      return [];
    }

    const urls = new Set();
    const raw = value.trim();
    const normalized = normalizeUrl(raw);
    if (normalized && isLikelyWebSourceUrl(normalized)) {
      urls.add(normalized);
    }

    for (const found of extractUrlsFromText(raw)) {
      if (isLikelyWebSourceUrl(found)) {
        urls.add(found);
      }
    }

    try {
      const decoded = decodeURIComponent(raw);
      if (decoded !== raw) {
        const decodedNormalized = normalizeUrl(decoded);
        if (decodedNormalized && isLikelyWebSourceUrl(decodedNormalized)) {
          urls.add(decodedNormalized);
        }
        for (const found of extractUrlsFromText(decoded)) {
          if (isLikelyWebSourceUrl(found)) {
            urls.add(found);
          }
        }
      }
    } catch {
      // Ignore malformed URI component encoding.
    }

    return [...urls];
  }

  function extractUrlsFromAttributes(element) {
    const urls = new Set();
    const nodes = [element, ...element.querySelectorAll("*")].slice(0, MAX_ATTRIBUTE_NODES_PER_CARD);

    for (const node of nodes) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      for (const attrName of node.getAttributeNames()) {
        if (!URL_LIKE_ATTRIBUTE_NAME_REGEX.test(attrName)) {
          continue;
        }

        const attrValue = node.getAttribute(attrName);
        if (!attrValue) {
          continue;
        }

        for (const found of extractUrlsFromAttributeValue(attrValue)) {
          urls.add(found);
        }
      }
    }

    return [...urls];
  }

  function getNotebookLmSourceRows() {
    const rows = new Set();
    const selectors = [
      ".single-source-container",
      "[class*='single-source-container']"
    ];

    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        if (!(node instanceof HTMLElement) || !isElementVisible(node) || node.closest(`#${EXTENSION_ID}`)) {
          return;
        }
        rows.add(node);
      });
    }

    return [...rows];
  }

  function parseGithubTitleUrl(value) {
    if (typeof value !== "string") {
      return null;
    }

    const match = value.trim().match(/^github\s*-\s*([a-z0-9_.-]+\/[a-z0-9_.-]+)\s*$/i);
    if (!match) {
      return null;
    }

    return normalizeUrl(`https://github.com/${match[1]}`);
  }

  function extractUrlsFromSourceMetadata(card) {
    const urls = new Set();
    const textCandidates = new Set();

    const titleNode = card.querySelector(".source-title, [class*='source-title']");
    if (titleNode instanceof HTMLElement) {
      textCandidates.add(titleNode.getAttribute("aria-label") || "");
      textCandidates.add(titleNode.innerText || "");
    }

    const menuButton = card.querySelector(
      ".source-item-more-button, [class*='source-item-more-button'], button[aria-label='More']"
    );
    if (menuButton instanceof HTMLElement) {
      textCandidates.add(menuButton.getAttribute("aria-description") || "");
      textCandidates.add(menuButton.getAttribute("aria-label") || "");
      textCandidates.add(menuButton.getAttribute("title") || "");
    }

    const checkboxInput = card.querySelector("input[type='checkbox'][aria-label]");
    if (checkboxInput instanceof HTMLInputElement) {
      textCandidates.add(checkboxInput.getAttribute("aria-label") || "");
    }

    for (const text of textCandidates) {
      for (const found of extractUrlsFromText(text)) {
        if (isLikelyWebSourceUrl(found)) {
          urls.add(found);
        }
      }

      const githubUrl = parseGithubTitleUrl(text);
      if (githubUrl && isLikelyWebSourceUrl(githubUrl)) {
        urls.add(githubUrl);
      }
    }

    return [...urls];
  }

  function isWebSourceCard(card) {
    const iconNode = card.querySelector(".source-item-source-icon, [class*='source-item-source-icon']");
    if (!(iconNode instanceof HTMLElement)) {
      return true;
    }

    const iconText = (iconNode.textContent || "").trim().toLowerCase();
    if (iconText === "web") {
      return true;
    }

    const iconLabel = nodeLabel(iconNode);
    return iconLabel.includes("web");
  }

  function getChecklistSourceRows() {
    const rows = new Set();
    const checkboxes = [
      ...document.querySelectorAll("input[type='checkbox'], [role='checkbox']")
    ].filter((node) => node instanceof HTMLElement && !node.closest(`#${EXTENSION_ID}`));

    for (const checkbox of checkboxes) {
      const row = checkbox.closest(".single-source-container, [class*='single-source-container'], [role='listitem'], li, article");
      if (!(row instanceof HTMLElement) || !isElementVisible(row)) {
        continue;
      }

      const label = nodeLabel(row);
      if (!label || label.includes("select all sources")) {
        continue;
      }

      // Skip broad wrappers that hold many rows.
      const nestedCheckboxCount = row.querySelectorAll("input[type='checkbox'], [role='checkbox']").length;
      if (nestedCheckboxCount > 2) {
        continue;
      }

      rows.add(row);
    }

    return [...rows];
  }

  function getCandidateSourceCards() {
    const notebookRows = getNotebookLmSourceRows();
    if (notebookRows.length > 0) {
      return notebookRows.slice(0, MAX_CANDIDATE_CARDS);
    }

    const selectors = [
      "[data-testid*='source' i]",
      "[class*='source' i]",
      "[id*='source' i]",
      "[aria-label*='source' i]"
    ];

    const cards = new Set();
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        if (!(node instanceof HTMLElement)) {
          return;
        }

        cards.add(node);
      });
    }

    // Fallback for source rows that don't expose "source" in class/test id.
    for (const row of getChecklistSourceRows()) {
      cards.add(row);
    }

    // Some NotebookLM builds expose source cards only through action buttons.
    document.querySelectorAll("button, [role='button']").forEach((button) => {
      if (!(button instanceof HTMLElement) || !isElementVisible(button)) {
        return;
      }

      const label = nodeLabel(button);
      const mentionsSource = label.includes("source");
      const isAction = label.includes("more") || label.includes("option") || label.includes("action") || label.includes("menu");
      if (!mentionsSource || !isAction) {
        return;
      }

      const card = button.closest("[data-testid*='source' i], [class*='source' i], [id*='source' i], article, li, section, div");
      if (card instanceof HTMLElement) {
        cards.add(card);
      }
    });

    const filtered = [...cards].filter((card) => {
      if (!(card instanceof HTMLElement) || !isElementVisible(card) || card.closest(`#${EXTENSION_ID}`)) {
        return false;
      }

      const label = nodeLabel(card);
      if (!label || label.includes("select all sources")) {
        return false;
      }

      return true;
    });

    filtered.sort((a, b) => getDomDepth(b) - getDomDepth(a));
    return filtered.slice(0, MAX_CANDIDATE_CARDS);
  }

  function isLikelyWebSourceUrl(value) {
    const normalized = normalizeUrl(value);
    return Boolean(normalized && !isBlockedNotebookUrl(normalized));
  }

  function extractUrlsFromElement(element) {
    const urls = new Set();

    for (const url of extractUrlsFromAttributes(element)) {
      if (isLikelyWebSourceUrl(url)) {
        urls.add(url);
      }
    }

    // Prefer explicit links first to avoid scraping surrounding page text.
    const links = element.querySelectorAll("a[href]");
    for (const link of links) {
      const href = link.getAttribute("href");
      const normalized = normalizeUrl(href || "");
      if (normalized && isLikelyWebSourceUrl(normalized)) {
        urls.add(normalized);
      }
    }

    const textUrls = extractUrlsFromText(element.innerText || "");
    for (const url of textUrls) {
      if (isLikelyWebSourceUrl(url)) {
        urls.add(url);
      }
    }

    return [...urls];
  }

  function getMenuButtonForCard(card) {
    return findClickable(card, ["more", "menu", "options", "actions"]);
  }

  function extractWebSourceEntries() {
    const entries = [];
    const seenCards = new Set();
    const cards = getCandidateSourceCards();

    for (const card of cards) {
      if (card.closest(`#${EXTENSION_ID}`) || !isElementVisible(card)) {
        continue;
      }

      if (!isWebSourceCard(card)) {
        continue;
      }

      const menuButton = getMenuButtonForCard(card);
      if (!(menuButton instanceof HTMLElement)) {
        continue;
      }

      const cardUrls = [
        ...extractUrlsFromElement(card),
        ...extractUrlsFromSourceMetadata(card)
      ];
      if (cardUrls.length === 0) {
        continue;
      }

      const uniqueCardUrls = [...new Set(cardUrls)];
      const preferredUrl = uniqueCardUrls.find((url) => canonicalizeUrl(url));
      if (!preferredUrl) {
        continue;
      }

      if (!seenCards.has(card)) {
        entries.push({ url: preferredUrl, card });
        seenCards.add(card);
      }
    }

    entries.sort((a, b) => getDomDepth(b.card) - getDomDepth(a.card));
    return entries;
  }

  function findClickable(element, phrases) {
    const candidates = [
      ...element.querySelectorAll("button, [role='button'], [aria-label], [title]")
    ];

    return candidates.find((candidate) => {
      if (!(candidate instanceof HTMLElement) || !isElementVisible(candidate)) {
        return false;
      }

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

  function findDialogRoot(preferredChild) {
    if (preferredChild instanceof HTMLElement) {
      const closestDialog = preferredChild.closest("[role='dialog'], [aria-modal='true']");
      if (closestDialog instanceof HTMLElement) {
        return closestDialog;
      }
    }

    const dialogs = [...document.querySelectorAll("[role='dialog'], [aria-modal='true']")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node));
    return dialogs.at(-1) || document.body;
  }

  function findUrlInput(root = document.body) {
    const controls = [...root.querySelectorAll("input, textarea, [contenteditable='true']")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node));

    const labeledControl = controls.find((control) => {
      const labels = nodeLabel(control);
      return labels.includes("url") || labels.includes("website") || labels.includes("link") || labels.includes("web address");
    });

    if (labeledControl instanceof HTMLElement) {
      return labeledControl;
    }

    if (root === document.body) {
      return null;
    }

    const textLikeControls = controls.filter((control) => {
      if (control instanceof HTMLInputElement) {
        const type = (control.type || "text").toLowerCase();
        return type === "url" || type === "text" || type === "search";
      }
      return control instanceof HTMLTextAreaElement || control.getAttribute("contenteditable") === "true";
    });

    if (textLikeControls.length === 1 && textLikeControls[0] instanceof HTMLElement) {
      return textLikeControls[0];
    }

    return null;
  }

  function findSubmitButton(root) {
    if (root === document.body) {
      return null;
    }

    const candidates = [...root.querySelectorAll("button, [role='button']")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node));

    let bestButton = null;
    let bestScore = -Infinity;

    for (const node of candidates) {
      const label = nodeLabel(node);
      const isConfirmAction =
        label.includes("insert") ||
        label.includes("import") ||
        label.includes("add source") ||
        label === "add" ||
        label.includes("submit");
      const isDismissAction = label.includes("cancel") || label.includes("close") || label.includes("back");

      if (!isConfirmAction || isDismissAction) {
        continue;
      }

      const score =
        (label.includes("insert") ? 50 : 0) +
        (label.includes("import") ? 45 : 0) +
        (label.includes("add source") ? 40 : 0) +
        (label === "add" ? 20 : 0) +
        (label.includes("submit") ? 15 : 0);

      if (score > bestScore) {
        bestScore = score;
        bestButton = node;
      }
    }

    return bestButton;
  }

  async function chooseWebsiteSourceType(root) {
    if (root === document.body) {
      return false;
    }

    const candidates = [...root.querySelectorAll("button, [role='button'], [role='option'], [tabindex]")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node));

    const option = candidates.find((node) => {
      const text = nodeLabel(node);
      return text.includes("website") || text.includes("web page") || text.includes("url") || text.includes("link");
    });

    if (!(option instanceof HTMLElement)) {
      return false;
    }

    option.click();
    await sleep(260);
    return true;
  }

  function setControlValue(control, value) {
    if (control instanceof HTMLInputElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setter) {
        setter.call(control, value);
      } else {
        control.value = value;
      }
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    if (control instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) {
        setter.call(control, value);
      } else {
        control.value = value;
      }
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    if (control instanceof HTMLElement && control.getAttribute("contenteditable") === "true") {
      control.focus();
      control.textContent = value;
      control.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
      return true;
    }

    return false;
  }

  function closeTransientUi(root = findDialogRoot()) {
    if (root !== document.body) {
      const dismiss = [...root.querySelectorAll("button, [role='button']")]
        .filter((node) => node instanceof HTMLElement && isElementVisible(node))
        .find((node) => {
          const text = nodeLabel(node);
          return text.includes("cancel") || text === "close" || text === "done";
        });

      if (dismiss instanceof HTMLElement) {
        dismiss.click();
      }
    }

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  function getVisibleDeleteDialogs() {
    const dialogNodes = [
      ...document.querySelectorAll(
        ".delete-source-container, [role='dialog'], [aria-modal='true'], .mat-mdc-dialog-container"
      )
    ].filter((node) => node instanceof HTMLElement && isElementVisible(node) && !node.closest(`#${EXTENSION_ID}`));

    return dialogNodes.filter((node) => {
      const label = nodeLabel(node);
      const className = (node.className || "").toString().toLowerCase();
      const hasDeleteClass = className.includes("delete-source-container");
      const buttons = [...node.querySelectorAll("button, [role='button'], input[type='submit']")]
        .filter((button) => button instanceof HTMLElement && isElementVisible(button))
        .map((button) => nodeLabel(button));
      const hasDeleteButton = buttons.some((text) => text.includes("delete") || text.includes("remove") || text.includes("confirm deletion"));
      const hasCancelButton = buttons.some((text) => text.includes("cancel"));
      const mentionsDelete = label.includes("delete");

      return (hasDeleteClass || mentionsDelete) && hasDeleteButton && hasCancelButton;
    });
  }

  function findDeleteConfirmButton(root) {
    const candidates = [...root.querySelectorAll("button, [role='button'], input[type='submit']")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node));

    let best = null;
    let bestScore = -Infinity;

    for (const node of candidates) {
      const label = nodeLabel(node);
      const isCancel = label.includes("cancel") || label.includes("close") || label.includes("back");
      if (isCancel) {
        continue;
      }

      let score = 0;
      if (node instanceof HTMLButtonElement && node.type.toLowerCase() === "submit") {
        score += 70;
      }
      if (label.includes("confirm deletion")) {
        score += 65;
      }
      if (label.includes("delete")) {
        score += 55;
      }
      if (label.includes("remove")) {
        score += 35;
      }
      if (node.classList.contains("submit")) {
        score += 40;
      }

      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }

    if (bestScore <= 0) {
      return null;
    }

    return best;
  }

  async function removeSourceCard(card) {
    if (!(card instanceof HTMLElement) || !card.isConnected) {
      return false;
    }

    const menuButton = getMenuButtonForCard(card);
    if (!(menuButton instanceof HTMLElement)) {
      return false;
    }

    menuButton.click();
    await sleep(220);

    const actionCandidates = [...document.querySelectorAll("button, [role='menuitem'], [role='button']")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node));
    const menuCenter = getElementCenter(menuButton);

    let removeAction = null;
    let bestScore = -Infinity;
    for (const node of actionCandidates) {
      const text = nodeLabel(node);
      const isDelete = text.includes("remove") || text.includes("delete");
      if (!isDelete) {
        continue;
      }

      const specificity =
        (text.includes("remove source") || text.includes("delete source") ? 60 : 0) +
        (text.includes("source") ? 30 : 0) +
        (text.includes("web") || text.includes("url") ? 12 : 0);
      const proximityPenalty = distanceBetween(menuCenter, getElementCenter(node)) / 30;
      const score = specificity - proximityPenalty;

      if (score > bestScore) {
        bestScore = score;
        removeAction = node;
      }
    }

    if (!(removeAction instanceof HTMLElement)) {
      closeTransientUi(findDialogRoot());
      return false;
    }

    removeAction.click();
    await sleep(260);

    const deleteDialogs = getVisibleDeleteDialogs();
    if (deleteDialogs.length > 0) {
      const dialog = deleteDialogs.at(-1);
      const confirm = dialog ? findDeleteConfirmButton(dialog) : null;
      if (!(confirm instanceof HTMLElement)) {
        if (dialog instanceof HTMLElement) {
          closeTransientUi(dialog);
        } else {
          closeTransientUi(findDialogRoot());
        }
        return false;
      }

      confirm.click();
      await sleep(260);

      for (let i = 0; i < 12; i += 1) {
        if (getVisibleDeleteDialogs().length === 0) {
          break;
        }
        await sleep(120);
      }

      if (getVisibleDeleteDialogs().length > 0) {
        return false;
      }
    }

    return true;
  }

  async function clickAddSourceButton() {
    const candidates = [...document.querySelectorAll("button, [role='button']")]
      .filter((node) => node instanceof HTMLElement && isElementVisible(node))
      .filter((node) => !node.closest(`#${EXTENSION_ID}`));

    const button =
      candidates.find((node) => nodeLabel(node).includes("add source")) ||
      candidates.find((node) => {
        const text = nodeLabel(node);
        return text.includes("add") && text.includes("source");
      });

    if (!(button instanceof HTMLElement)) {
      return null;
    }

    button.click();
    await sleep(250);
    return button;
  }

  function findSourceEntryRootFromButton(button) {
    const candidateRoots = [
      ...document.querySelectorAll("[role='dialog'], [aria-modal='true'], [class*='modal' i], [class*='drawer' i], [class*='panel' i], aside")
    ].filter((node) => node instanceof HTMLElement && isElementVisible(node));

    const anchoredRoot = button?.closest("aside, section, div");
    if (anchoredRoot instanceof HTMLElement && isElementVisible(anchoredRoot)) {
      candidateRoots.push(anchoredRoot);
    }

    for (let i = candidateRoots.length - 1; i >= 0; i -= 1) {
      const root = candidateRoots[i];
      if (findUrlInput(root)) {
        return root;
      }
    }

    return findDialogRoot();
  }

  async function openUrlEntryFlow() {
    const addButton = await clickAddSourceButton();
    if (!(addButton instanceof HTMLElement)) {
      return null;
    }

    let root = findSourceEntryRootFromButton(addButton);
    let urlInput = findUrlInput(root);

    if (!(urlInput instanceof HTMLElement)) {
      await chooseWebsiteSourceType(root);
      root = findSourceEntryRootFromButton(addButton);
      urlInput = findUrlInput(root);
    }

    if (!(urlInput instanceof HTMLElement)) {
      return null;
    }

    const dialogRoot = findDialogRoot(urlInput);
    if (dialogRoot !== document.body) {
      root = dialogRoot;
    }

    const submitButton =
      findSubmitButton(root) ||
      findSubmitButton(urlInput.closest("form, [role='dialog'], [aria-modal='true'], [class*='modal' i], [class*='panel' i]") || root);
    if (!(submitButton instanceof HTMLElement)) {
      return null;
    }

    return { urlInput, submitButton, root };
  }

  async function canReAddSources() {
    const flow = await openUrlEntryFlow();
    if (!flow) {
      return false;
    }
    closeTransientUi(flow.root);
    await sleep(150);
    return true;
  }

  async function reAddUrl(url) {
    const flow = await openUrlEntryFlow();
    if (!flow) {
      return false;
    }

    const { urlInput, submitButton, root } = flow;
    urlInput.focus();
    const setOk = setControlValue(urlInput, url);
    if (!setOk) {
      closeTransientUi(root);
      return false;
    }

    await sleep(100);
    submitButton.click();
    await sleep(700);
    return true;
  }

  async function addUrlsWithoutRemoving(urls, log) {
    if (!Array.isArray(urls) || urls.length === 0) {
      log("No saved URLs available to restore.");
      return;
    }

    const canAdd = await canReAddSources();
    if (!canAdd) {
      log("Could not verify the Add source URL input. Restore was not run.");
      return;
    }

    let addedCount = 0;
    for (const url of urls) {
      const reAdded = await reAddUrl(url);
      if (reAdded) {
        addedCount += 1;
        log(`Restored: ${url}`);
      } else {
        log(`Failed to restore: ${url}`);
      }
      await sleep(300);
    }

    log(`Restore complete. ${addedCount}/${urls.length} URLs were added.`);
  }

  function parseUrlsFromText(value) {
    if (typeof value !== "string" || value.trim().length === 0) {
      return [];
    }

    const urls = new Set();
    const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const line of lines) {
      const normalized = normalizeUrl(line);
      if (normalized && isLikelyWebSourceUrl(normalized)) {
        urls.add(normalized);
      }
    }

    return [...urls];
  }

  function findCardForUrl(url, excludedCards = new Set()) {
    const entries = extractWebSourceEntries();
    const found = entries.find((entry) => urlsEquivalent(entry.url, url) && !excludedCards.has(entry.card));
    return found ? found.card : null;
  }

  async function refreshAllWebSources(log) {
    let entries = extractWebSourceEntries();
    if (entries.length === 0) {
      log("Primary scan found no URLs.");
    }

    if (entries.length > MAX_REFRESH_SOURCES) {
      log(`Detected ${entries.length} sources. Limiting to first ${MAX_REFRESH_SOURCES} to prevent runaway automation.`);
      entries = entries.slice(0, MAX_REFRESH_SOURCES);
    }

    const urls = entries.map((entry) => entry.url);

    if (urls.length === 0) {
      log("No web URLs found automatically.");
      const pasted = window.prompt("Could not detect source URLs automatically. Paste URL(s), one per line:", "");
      const pastedUrls = parseUrlsFromText(pasted || "");
      if (pastedUrls.length === 0) {
        log("No valid URLs provided.");
        return;
      }
      saveUrlSnapshot(pastedUrls);
      log(`Saved recovery snapshot with ${pastedUrls.length} URL(s) from manual input.`);
      await addUrlsWithoutRemoving(pastedUrls, log);
      return;
    }

    saveUrlSnapshot(urls);
    log(`Saved recovery snapshot with ${urls.length} URL(s).`);

    const canAdd = await canReAddSources();
    if (!canAdd) {
      log("Could not verify the Add source URL input. Aborted before removing sources.");
      return;
    }

    log(`Found ${urls.length} web source(s). Refreshing one-by-one...`);

    let refreshedCount = 0;
    const removedCards = new Set();
    for (const entry of entries) {
      const reAdded = await reAddUrl(entry.url);
      if (!reAdded) {
        log(`Failed to add replacement (kept existing source): ${entry.url}`);
        continue;
      }

      const originalCard = entry.card.isConnected && !removedCards.has(entry.card)
        ? entry.card
        : findCardForUrl(entry.url, removedCards);
      if (!(originalCard instanceof HTMLElement)) {
        log(`Added replacement but could not find original card to remove: ${entry.url}`);
        continue;
      }

      const removed = await removeSourceCard(originalCard);
      if (!removed) {
        log(`Added replacement but could not remove original source: ${entry.url}`);
        continue;
      }

      removedCards.add(originalCard);
      refreshedCount += 1;
      log(`Refreshed (replaced): ${entry.url}`);
      await sleep(300);
    }

    log(`Refresh complete. ${refreshedCount}/${urls.length} sources were refreshed.`);
  }

  function getPanelMountPoint() {
    const sourceContents = document.querySelector(".source-panel-content .contents, source-picker .contents");
    if (sourceContents instanceof HTMLElement) {
      const discovery = sourceContents.querySelector(".source-discovery-container");
      if (discovery instanceof HTMLElement && discovery.parentElement instanceof HTMLElement) {
        return { parent: discovery.parentElement, anchor: discovery };
      }

      const buttonRow = sourceContents.querySelector(".button-row");
      if (buttonRow instanceof HTMLElement && buttonRow.parentElement instanceof HTMLElement) {
        return { parent: buttonRow.parentElement, anchor: buttonRow };
      }

      return { parent: sourceContents, anchor: null };
    }

    return { parent: document.body, anchor: null };
  }

  function placePanel(root) {
    if (!(root instanceof HTMLElement)) {
      return;
    }

    const { parent, anchor } = getPanelMountPoint();
    root.classList.toggle("nwsr-floating", parent === document.body);

    if (anchor instanceof HTMLElement && anchor.parentElement === parent) {
      if (root.parentElement !== parent || root.previousElementSibling !== anchor) {
        anchor.insertAdjacentElement("afterend", root);
      }
      return;
    }

    if (root.parentElement !== parent) {
      parent.appendChild(root);
    }
  }

  function mountPanel() {
    let root = document.getElementById(EXTENSION_ID);
    if (!(root instanceof HTMLElement)) {
      root = document.createElement("div");
      root.id = EXTENSION_ID;
      root.innerHTML = `
        <div class="nwsr-panel">
          <div class="nwsr-header">
            <p class="nwsr-kicker">NotebookLM Utility</p>
            <h3>Web Source Refresher</h3>
          </div>
          <p class="nwsr-hint">Re-add detected URL sources to force a fresh NotebookLM scrape.</p>
          <div class="nwsr-actions">
            <button id="nwsr-refresh-btn" type="button">Refresh web sources</button>
            <button id="nwsr-restore-btn" class="nwsr-secondary-btn" type="button">Restore last detected URLs</button>
          </div>
          <p class="nwsr-log-label">Activity</p>
          <pre id="nwsr-log" aria-live="polite">Ready.</pre>
        </div>
      `;
    }

    placePanel(root);

    if (root.dataset.nwsrBound === "1") {
      return;
    }

    const logElement = root.querySelector("#nwsr-log");
    const refreshButton = root.querySelector("#nwsr-refresh-btn");
    const restoreButton = root.querySelector("#nwsr-restore-btn");
    let busy = false;

    const log = (message) => {
      if (!(logElement instanceof HTMLElement)) {
        return;
      }
      const now = new Date().toLocaleTimeString();
      logElement.textContent = `[${now}] ${message}\n${logElement.textContent}`;
    };

    if (refreshButton instanceof HTMLButtonElement) {
      refreshButton.addEventListener("click", async () => {
        if (busy) {
          log("A refresh is already running. Please wait.");
          return;
        }
        busy = true;
        refreshButton.disabled = true;
        if (restoreButton instanceof HTMLButtonElement) {
          restoreButton.disabled = true;
        }
        try {
          await refreshAllWebSources(log);
        } finally {
          refreshButton.disabled = false;
          if (restoreButton instanceof HTMLButtonElement) {
            restoreButton.disabled = false;
          }
          busy = false;
        }
      });
    }

    if (restoreButton instanceof HTMLButtonElement) {
      restoreButton.addEventListener("click", async () => {
        if (busy) {
          log("A refresh is already running. Please wait.");
          return;
        }
        busy = true;
        restoreButton.disabled = true;
        if (refreshButton instanceof HTMLButtonElement) {
          refreshButton.disabled = true;
        }
        try {
          let snapshotUrls = loadUrlSnapshot();
          if (snapshotUrls.length === 0) {
            const pasted = window.prompt("No saved snapshot found. Paste URLs to restore (one per line):", "");
            snapshotUrls = parseUrlsFromText(pasted || "");
          }
          await addUrlsWithoutRemoving(snapshotUrls, log);
        } finally {
          restoreButton.disabled = false;
          if (refreshButton instanceof HTMLButtonElement) {
            refreshButton.disabled = false;
          }
          busy = false;
        }
      });
    }

    root.dataset.nwsrBound = "1";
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
