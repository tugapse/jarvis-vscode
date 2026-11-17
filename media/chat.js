// @ts-check
(function () {
  // @ts-ignore acquireVsCodeApi is injected by VS Code
  const vscode = acquireVsCodeApi();
  const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

  const messages = $("messages");
  const empty = $("empty");
  const input = $("input");
  const sendBtn = $("send");
  const stopBtn = $("stop");
  const modelSel = $("model");
  const statusDot = $("status");
  const includeContext = $("includeContext");

  const saved = vscode.getState() || {};
  includeContext.checked = !!saved.includeContext;

  /** @type {HTMLElement | null} */ let current = null;
  let currentText = "";
  let busy = false;
  let renderPending = false;

  // ---------- markdown (escape first, then a small safe subset) ----------
  const esc = (/** @type {string} */ s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function inline(/** @type {string} */ s) {
    const codes = /** @type {string[]} */ ([]);
    s = s.replace(/`([^`\n]+)`/g, (_, c) => {
      codes.push(c);
      return `\u0000${codes.length - 1}\u0000`;
    });
    s = esc(s)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
  }

  function markdown(/** @type {string} */ src) {
    const out = [];
    const lines = src.split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^(`{3,})\s*([\w+#.-]*)\s*$/);
      if (fence) {
        const body = [];
        i++;
        while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++]);
        i++; // closing fence (or end of a still-streaming block)
        out.push(
          `<div class="code"><div class="code-head"><span>${esc(fence[2] || "text")}</span>` +
            `<button class="copy" title="Copy">Copy</button></div><pre><code>${esc(body.join("\n"))}</code></pre></div>`,
        );
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        out.push(`<h${heading[1].length + 2}>${inline(heading[2])}</h${heading[1].length + 2}>`);
        i++;
        continue;
      }
      if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
        const ordered = /^\s*\d+\./.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
          items.push(`<li>${inline(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""))}</li>`);
          i++;
        }
        out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
        continue;
      }
      if (!line.trim()) {
        i++;
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(`{3,}|#{1,4}\s|\s*([-*]|\d+\.)\s)/.test(lines[i])) {
        para.push(inline(lines[i++]));
      }
      out.push(`<p>${para.join("<br>")}</p>`);
    }
    return out.join("");
  }

  // ---------- UI helpers ----------
  function addMessage(/** @type {string} */ role, /** @type {string} */ html) {
    empty.hidden = true;
    const el = document.createElement("div");
    el.className = `msg ${role}`;
    el.innerHTML = html;
    messages.appendChild(el);
    scroll();
    return el;
  }

  function scroll() {
    messages.scrollTop = messages.scrollHeight;
  }

  function setBusy(/** @type {boolean} */ value) {
    busy = value;
    sendBtn.hidden = value;
    stopBtn.hidden = !value;
  }

  function renderCurrent() {
    renderPending = false;
    if (!current) return;
    current.innerHTML = currentText ? markdown(currentText) : '<span class="typing">Thinking…</span>';
    scroll();
  }

  function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = "";
    vscode.postMessage({ type: "send", text, includeContext: includeContext.checked });
  }

  // ---------- events ----------
  sendBtn.addEventListener("click", send);
  stopBtn.addEventListener("click", () => vscode.postMessage({ type: "stop" }));
  $("refresh").addEventListener("click", () => vscode.postMessage({ type: "refreshModels" }));
  input.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  includeContext.addEventListener("change", () =>
    vscode.setState({ ...(vscode.getState() || {}), includeContext: includeContext.checked }),
  );
  modelSel.addEventListener("change", () => vscode.postMessage({ type: "setModel", model: modelSel.value }));
  messages.addEventListener("click", (/** @type {MouseEvent} */ e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest(".copy");
    if (!btn) return;
    const code = btn.closest(".code")?.querySelector("code")?.textContent || "";
    navigator.clipboard.writeText(code).then(() => {
      btn.textContent = "Copied";
      setTimeout(() => (btn.textContent = "Copy"), 1200);
    });
  });

  window.addEventListener("message", (event) => {
    const msg = event.data;
    switch (msg.type) {
      case "models": {
        modelSel.innerHTML = "";
        const def = document.createElement("option");
        def.value = "";
        def.textContent = msg.loaded ? `Server default (${msg.loaded})` : "Server default";
        modelSel.appendChild(def);
        for (const key of msg.models) {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = key;
          modelSel.appendChild(opt);
        }
        if (msg.selected && !msg.models.includes(msg.selected)) {
          const opt = document.createElement("option");
          opt.value = msg.selected;
          opt.textContent = `${msg.selected} (not on server)`;
          modelSel.appendChild(opt);
        }
        modelSel.value = msg.selected || "";
        if (msg.error) modelSel.title = msg.error;
        break;
      }
      case "status":
        statusDot.className = `dot ${msg.online ? "online" : "offline"}`;
        statusDot.title = msg.online ? `Online — ${msg.model}` : "Brain Server offline";
        break;
      case "userMessage":
        addMessage(
          "user",
          (msg.contextLabel ? `<div class="ctx-chip">📎 ${esc(msg.contextLabel)}</div>` : "") +
            `<p>${esc(msg.text).replace(/\n/g, "<br>")}</p>`,
        );
        break;
      case "assistantStart":
        currentText = "";
        current = addMessage("assistant", '<span class="typing">Thinking…</span>');
        setBusy(true);
        break;
      case "token":
        currentText += msg.text;
        if (!renderPending) {
          renderPending = true;
          requestAnimationFrame(renderCurrent);
        }
        break;
      case "assistantEnd":
        renderCurrent();
        if (current) {
          if (msg.stopped) current.insertAdjacentHTML("beforeend", '<div class="note">Stopped.</div>');
          if (msg.failed && !currentText) current.remove();
        }
        current = null;
        setBusy(false);
        input.focus();
        break;
      case "error":
        addMessage("error", `<p>${esc(msg.message)}</p>`);
        break;
      case "cleared":
        messages.querySelectorAll(".msg").forEach((/** @type {Element} */ el) => el.remove());
        empty.hidden = false;
        current = null;
        setBusy(false);
        break;
    }
  });

  vscode.postMessage({ type: "ready" });
})();
