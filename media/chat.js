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
  const contextMode = $("contextMode");

  const saved = vscode.getState() || {};
  contextMode.value = saved.contextMode || "none";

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

  /** SEARCH lines red, REPLACE lines green, markers dimmed; the text stays exactly the same. */
  function patchHtml(/** @type {string[]} */ body) {
    let part = "";
    return body
      .map((l) => {
        if (/^\s*<{5,9}\s*SEARCH\s*$/.test(l)) part = "del";
        else if (/^\s*={5,9}\s*$/.test(l)) part = "add";
        else if (/^\s*>{5,9}\s*REPLACE\s*$/.test(l)) part = "";
        else return `<span class="${part}">${esc(l)}</span>`;
        return `<span class="marker">${esc(l)}</span>`;
      })
      .join("\n");
  }

  function markdown(/** @type {string} */ src, final = false) {
    const out = [];
    let block = 0;
    const lines = src.split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^(`{3,})\s*(.*?)\s*$/);
      if (fence) {
        const body = [];
        let info = fence[2];
        // No path in the fence: take it from a "File: path" line just above the block, if any.
        if (!/[\/\\]|\.\w+(:\d+(-\d+)?)?$/.test(info)) {
          let k = i - 1;
          while (k >= 0 && !lines[k].trim()) k--;
          const prev = k >= 0 ? lines[k].trim() : "";
          const m = prev.match(/^\W*file\W*:?\s*\W*([\w./\\-]+\.\w+(?::\d+(?:-\d+)?)?)/i);
          if (m) info = `${info.split(/\s+/)[0] || ""} ${m[1]}`.trim();
        }
        i++;
        while (i < lines.length && !/^`{3,}\s*$/.test(lines[i])) body.push(lines[i++]);
        i++; // closing fence (or end of a still-streaming block)
        if (/^tools?$/i.test(info)) {
          const calls = body.filter((l) => l.trim()).map((l) => `<div>🔧 ${esc(l.trim())}</div>`).join("");
          out.push(`<div class="tool-call">${calls || "🔧 …"}</div>`);
          continue;
        }
        const isPatch = body.some((l) => /^\s*<{5,9}\s*SEARCH\s*$/.test(l));
        const actions = final
          ? `<button class="apply" title="Show a diff and apply to the file">Apply</button>` +
            `<button class="insert" title="Insert at the cursor / replace the selection">Insert</button>`
          : "";
        out.push(
          `<div class="code" data-block="${block++}" data-info="${esc(info)}"><div class="code-head">` +
            `<span class="label">${esc(info || "text")}</span><span class="btns">${actions}` +
            `<button class="copy" title="Copy">Copy</button></span></div><pre><code>${isPatch ? patchHtml(body) : esc(body.join("\n"))}</code></pre></div>`,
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

  function renderCurrent(final = false) {
    renderPending = false;
    if (!current) return;
    current.innerHTML = currentText ? markdown(currentText, final) : '<span class="typing">Thinking…</span>';
    scroll();
  }

  function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = "";
    vscode.postMessage({ type: "send", text, contextMode: contextMode.value });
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
  contextMode.addEventListener("change", () =>
    vscode.setState({ ...(vscode.getState() || {}), contextMode: contextMode.value }),
  );
  modelSel.addEventListener("change", () => vscode.postMessage({ type: "setModel", model: modelSel.value }));
  messages.addEventListener("click", (/** @type {MouseEvent} */ e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest("button");
    const box = /** @type {HTMLElement | null} */ (btn?.closest(".code"));
    if (!btn || !box) return;
    const code = box.querySelector("code")?.textContent || "";
    if (btn.classList.contains("copy")) {
      navigator.clipboard.writeText(code).then(() => {
        btn.textContent = "Copied";
        setTimeout(() => (btn.textContent = "Copy"), 1200);
      });
      return;
    }
    const msgId = Number(/** @type {HTMLElement} */ (box.closest(".msg"))?.dataset.id);
    const block = Number(box.dataset.block);
    if (btn.classList.contains("apply")) {
      btn.textContent = "Reviewing…";
      vscode.postMessage({ type: "apply", msgId, block, info: box.dataset.info || "", code });
    } else if (btn.classList.contains("insert")) {
      vscode.postMessage({ type: "insert", msgId, block, code });
    }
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
        current.dataset.id = String(msg.id);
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
        renderCurrent(true);
        if (current) {
          if (msg.stopped) current.insertAdjacentHTML("beforeend", '<div class="note">Stopped.</div>');
          if (msg.failed && !currentText) current.remove();
        }
        current = null;
        setBusy(false);
        input.focus();
        break;
      case "applied": {
        const box = messages.querySelector(`.msg[data-id="${msg.msgId}"] .code[data-block="${msg.block}"]`);
        const btn = box?.querySelector(msg.inserted ? ".insert" : ".apply");
        if (btn) {
          btn.textContent = msg.ok ? (msg.inserted ? "Inserted ✓" : "Applied ✓") : msg.inserted ? "Insert" : "Apply";
          btn.classList.toggle("done", !!msg.ok);
        }
        break;
      }
      case "toolResults":
        addMessage(
          "tools",
          msg.items.map((/** @type {any} */ r) => `<div class="${r.ok ? "" : "fail"}">${r.ok ? "✓" : "✗"} ${esc(r.label)}</div>`).join(""),
        );
        break;
      case "error":
        addMessage("error", `<p>${esc(msg.message).replace(/\n/g, "<br>")}</p>`);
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
