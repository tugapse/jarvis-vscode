// @ts-check
// Jarvis chat webview. Bundled by esbuild into dist/webview.js.
import hljs from "highlight.js/lib/common";

// @ts-ignore acquireVsCodeApi is injected by VS Code
const vscode = acquireVsCodeApi();
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

const messages = $("messages");
const welcome = $("welcome");
const input = $("input");
const sendBtn = $("send");
const stopBtn = $("stop");
const modelSel = $("model");
const personaSel = $("persona");
const statusDot = $("status");
const contextMode = $("contextMode");
const contextChip = $("contextChip");
const slashMenu = $("slashMenu");
const attachments = $("attachments");
const modeSel = $("mode");
const pairBanner = $("pairBanner");

const BASE_SLASH = [
  { cmd: "/explain", desc: "Explain the code in context" },
  { cmd: "/fix", desc: "Find and fix bugs (patch)" },
  { cmd: "/doc", desc: "Add docs / docstrings (patch)" },
  { cmd: "/tests", desc: "Write unit tests" },
  { cmd: "/review", desc: "Review the code for problems" },
  { cmd: "/commit", desc: "Generate a commit message (Jarvis task)", now: true },
  { cmd: "/compact", desc: "Compress this conversation's context and consolidate memory", now: true },
  { cmd: "/new", desc: "Start a new chat", now: true },
];
/** The built-in commands plus the server's pipeline shortcuts (/plan, /knowledge). */
let SLASH = BASE_SLASH;
/** @type {string | null} */ let activePipeline = null;

const saved = vscode.getState() || {};
contextMode.value = saved.contextMode || "active";
modeSel.value = saved.mode || "chat";
let paired = false;

/** @type {HTMLElement | null} */ let current = null;
let currentText = "";
let busy = false;
let renderPending = false;
let slashIndex = 0;
let stickToBottom = true;
/** @type {{active: string|null, visible: string|null}} */ let contextLabels = { active: null, visible: null };
/** @type {string[]} */ let images = [];
let visionModel = false;

// ---------------------------------------------------------------- markdown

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
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}

const FENCE = /^(`{3,})\s*(.*?)\s*$/;
const LIST = /^\s*([-*+]|\d+[.)])\s+/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** SEARCH lines red, REPLACE lines green, markers dimmed; the text stays exactly the same. */
function patchHtml(/** @type {string[]} */ lines) {
  let part = "";
  return lines
    .map((l) => {
      if (/^\s*<{5,9}\s*SEARCH\s*$/.test(l)) part = "del";
      else if (/^\s*={5,9}\s*$/.test(l)) part = "add";
      else if (/^\s*>{5,9}\s*REPLACE\s*$/.test(l)) part = "";
      else return `<span class="${part}">${esc(l)}</span>`;
      return `<span class="marker">${esc(l)}</span>`;
    })
    .join("\n");
}

function highlight(/** @type {string} */ code, /** @type {string} */ lang, /** @type {boolean} */ final) {
  if (!final) return esc(code); // highlighting every streamed frame is too slow
  const name = (lang || "").toLowerCase();
  try {
    if (name && hljs.getLanguage(name)) return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch {
    /* fall through */
  }
  return esc(code);
}

function splitRow(/** @type {string} */ line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

let blockCounter = 0;
let applyable = 0; // blocks of the reply with Apply and a file path: Apply all shows from 2

/** Renders a reply; `<think>` sections become collapsible blocks. */
function render(/** @type {string} */ src, final = false) {
  blockCounter = 0;
  applyable = 0;
  const out = [];
  const re = /<think>([\s\S]*?)(<\/think>|$)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) && m[0].length) {
    out.push(markdown(src.slice(last, m.index), final));
    const closed = m[2] === "</think>";
    const thought = m[1].trim();
    if (thought || !closed) {
      out.push(
        `<details class="think"${closed ? "" : " open"}><summary>${closed ? "Thought" : "Thinking…"}</summary>` +
          `<div class="think-body">${markdown(thought, final, true)}</div></details>`,
      );
    }
    last = m.index + m[0].length;
  }
  out.push(markdown(src.slice(last), final));
  if (final && applyable >= 2) {
    out.push(
      `<div class="apply-all-bar"><button class="apply-all" title="Review and apply every code block of this reply, one diff after another">Apply all (${applyable})</button></div>`,
    );
  }
  return out.join("");
}

function markdown(/** @type {string} */ src, final = false, nested = false) {
  const out = [];
  const lines = src.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(FENCE);
    if (fence) {
      const lines2 = [];
      let info = fence[2];
      // No path in the fence: take it from a "File: path" line just above the block, if any.
      if (!/[\/\\]|\.\w+(:\d+(-\d+)?)?$/.test(info)) {
        let k = i - 1;
        while (k >= 0 && !lines[k].trim()) k--;
        const prev = k >= 0 ? lines[k].trim() : "";
        const fm = prev.match(/^\W*file\W*:?\s*\W*([\w./\\-]+\.\w+(?::\d+(?:-\d+)?)?)/i);
        if (fm) info = `${info.split(/\s+/)[0] || ""} ${fm[1]}`.trim();
      }
      i++;
      while (i < lines.length && !/^`{3,}\s*$/.test(lines[i])) lines2.push(lines[i++]);
      const closed = i < lines.length;
      i++;
      if (/^tools?$/i.test(info)) continue; // tool calls show as steps of the reply
      const isPatch = lines2.some((l) => /^\s*<{5,9}\s*SEARCH\s*$/.test(l));
      const lang = info.split(/\s+/)[0] || "";
      const target = info.slice(lang.length).trim();
      // Small models often end the reply without the closing fence: once the reply is finished,
      // a block left open at its end is complete (a patch only if its last change is closed).
      const lastLine = [...lines2].reverse().find((l) => l.trim()) || "";
      const complete = closed || (final && (!isPatch || /^\s*>{5,9}\s*REPLACE\s*$/.test(lastLine)));
      const actions =
        final && !nested && complete
          ? `<button class="apply" title="Show a diff and apply to the file">Apply</button>` +
            `<button class="insert" title="Insert at the cursor / replace the selection">Insert</button>`
          : "";
      const code = lines2.join("\n");
      if (actions && target) applyable++;
      out.push(
        `<div class="code" data-block="${nested ? -1 : blockCounter++}" data-info="${esc(info)}">` +
          `<div class="code-head"><span class="label"><span class="lang">${esc(isPatch ? "patch" : lang || "text")}</span>` +
          (target ? ` <span class="target">${esc(target)}</span>` : "") +
          `</span><span class="btns">${actions}<button class="copy" title="Copy">Copy</button></span></div>` +
          `<pre><code class="hljs">${isPatch ? patchHtml(lines2) : highlight(code, lang, final)}</code></pre></div>`,
      );
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(heading[1].length + 2, 6);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(splitRow(lines[i++]));
      out.push(
        `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>` +
          `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      );
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${markdown(quote.join("\n"), final, true)}</blockquote>`);
      continue;
    }

    if (LIST.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items = [];
      while (i < lines.length && (LIST.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (LIST.test(lines[i])) {
          const text = lines[i].replace(LIST, "");
          const task = text.match(/^\[([ xX])\]\s+(.*)$/);
          items.push(task ? `<li class="task">${task[1] === " " ? "☐" : "☑"} ${inline(task[2])}</li>` : `<li>${inline(text)}</li>`);
        } else {
          items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `<br>${inline(lines[i].trim())}</li>`);
        }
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
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE.test(lines[i]) &&
      !/^(#{1,6}\s|\s*>)/.test(lines[i]) &&
      !LIST.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
    ) {
      para.push(inline(lines[i++]));
    }
    out.push(`<p>${para.join("<br>")}</p>`);
  }
  return out.join("");
}

// ---------------------------------------------------------------- messages

function scrollDown(force = false) {
  if (force || stickToBottom) messages.scrollTop = messages.scrollHeight;
}
messages.addEventListener("scroll", () => {
  stickToBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 60;
});

function addMessage(/** @type {string} */ role, /** @type {string} */ headHtml, /** @type {string} */ bodyHtml) {
  welcome.hidden = true;
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  el.innerHTML = (headHtml ? `<div class="msg-head">${headHtml}</div>` : "") + `<div class="msg-body">${bodyHtml}</div>`;
  messages.appendChild(el);
  if (role === "user") stickToBottom = true;
  scrollDown();
  return el;
}

const bodyOf = (/** @type {HTMLElement} */ el) => /** @type {HTMLElement} */ (el.querySelector(".msg-body"));
const TYPING = '<span class="typing"><span></span><span></span><span></span></span>';

function setBusy(/** @type {boolean} */ value) {
  busy = value;
  sendBtn.hidden = value;
  stopBtn.hidden = !value;
  document.body.classList.toggle("busy", value);
}

function renderCurrent(final = false) {
  renderPending = false;
  if (!current) return;
  // A reply that so far only calls tools renders empty: keep the typing dots until text arrives.
  const html = currentText ? render(currentText, final) : "";
  bodyOf(current).innerHTML = html || (final ? "" : TYPING);
  scrollDown();
}

function assistantFooter(/** @type {string} */ note, /** @type {string} */ stats) {
  return (
    `<div class="msg-foot">${note}<span class="stats">${stats}</span>` +
    `<span class="msg-actions"><button class="copy-msg" title="Copy the whole reply">Copy</button></span></div>`
  );
}

/** Only the newest Jarvis reply gets the Regenerate button. */
function refreshRegenerate() {
  messages.querySelectorAll(".regen").forEach((/** @type {Element} */ b) => b.remove());
  if (busy) return;
  const replies = messages.querySelectorAll(".msg.assistant");
  const lastReply = /** @type {HTMLElement | undefined} */ (replies[replies.length - 1]);
  if (lastReply?.classList.contains("agent")) return; // an agent run can't be replayed
  lastReply
    ?.querySelector(".msg-actions")
    ?.insertAdjacentHTML("afterbegin", '<button class="regen" title="Ask again">↻ Regenerate</button>');
}

const STEPS =
  '<details class="steps"><summary><span class="phase"></span><span class="count"></span></summary><div class="steps-list"></div></details>';

/** A Jarvis reply: header, steps panel (tool calls / agent steps, live phase), body. */
function assistantMessage(/** @type {any} */ o, /** @type {string} */ bodyHtml) {
  const el = addMessage("assistant", `<span class="who">Jarvis</span><span class="model">${esc(o.model || "")}</span>`, bodyHtml);
  el.dataset.id = String(o.id ?? -1);
  if (o.agent) el.classList.add("agent");
  bodyOf(el).insertAdjacentHTML("beforebegin", STEPS);
  for (const step of o.steps || []) addStep(el, step);
  return el;
}

function addStep(/** @type {HTMLElement} */ el, /** @type {{ok: boolean, label: string}} */ step) {
  const steps = el.querySelector(".steps");
  if (!steps) return;
  steps.querySelector(".steps-list").insertAdjacentHTML("beforeend", `<div class="${step.ok ? "" : "fail"}">${esc(step.label)}</div>`);
  steps.querySelector(".count").textContent = ` · ${steps.querySelectorAll(".steps-list > div").length}`;
}

/** After a reply: the steps panel stays (closed) only if there were steps. */
function finishSteps(/** @type {HTMLElement} */ el) {
  const steps = el.querySelector(".steps");
  if (!steps) return 0;
  const n = steps.querySelectorAll(".steps-list > div").length;
  if (!n) steps.remove();
  else steps.querySelector(".phase").textContent = "Steps";
  return n;
}

function fmtStats(/** @type {any} */ s) {
  if (!s) return "";
  const secs = s.ms / 1000;
  const parts = [`${secs < 10 ? secs.toFixed(1) : Math.round(secs)} s`];
  if (s.tokens && secs > 0.2) parts.push(`≈${Math.round(s.tokens / secs)} tok/s`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------- selects

const RELOAD = "__reload__";

/** "other/gemma/gemma4-gguf" → "gemma4-gguf" */
function shortName(/** @type {string} */ key) {
  return key.split("/").pop() || key;
}

/**
 * Fills a select: `top` options first, then the rest grouped by folder ("agents/x" → group "agents",
 * option "x"). Labels stay short so the pill below the input stays small.
 */
function fillGrouped(/** @type {HTMLSelectElement} */ sel, /** @type {{value:string,label:string}[]} */ top, /** @type {{value:string,label:string}[]} */ items) {
  sel.innerHTML = "";
  for (const t of top) sel.appendChild(new Option(t.label, t.value));
  /** @type {Map<string, HTMLOptGroupElement>} */
  const groups = new Map();
  for (const item of items) {
    const parts = item.label.split("/");
    const name = parts.pop() || item.label;
    const group = parts.join("/");
    const opt = new Option(name, item.value);
    opt.title = item.value;
    if (!group) {
      sel.appendChild(opt);
      continue;
    }
    let g = groups.get(group);
    if (!g) {
      g = document.createElement("optgroup");
      g.label = group;
      groups.set(group, g);
    }
    g.appendChild(opt);
  }
  [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)).forEach((g) => sel.appendChild(g));
}

// ---------------------------------------------------------------- composer

function updateChip() {
  const mode = contextMode.value;
  const label = mode === "active" ? contextLabels.active : mode === "visible" ? contextLabels.visible : null;
  contextChip.textContent = label || "";
  $("contextLine").hidden = !label;
  $("contextLine").title = label ? `Sent with your message: ${label}` : "";
}

function autoGrow() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 220) + "px";
}

function updateMode() {
  const agent = modeSel.value === "agent";
  $("personaPill").hidden = agent || !!activePipeline;
  $("pipelinePill").hidden = !activePipeline;
  $("pipelineName").textContent = activePipeline || "";
  pairBanner.hidden = !(agent || activePipeline) || paired;
  input.placeholder = activePipeline
    ? `Talk to the ${activePipeline} pipeline…  ( × to leave it )`
    : agent
      ? "Ask the Jarvis agents… they work in your workspace"
      : "Ask Jarvis…  ( / for commands )";
  document.body.classList.toggle("agent-mode", agent);
}

function send(text = input.value.trim(), mode = contextMode.value) {
  if ((!text && !images.length) || busy) return;
  input.value = "";
  autoGrow();
  hideSlash();
  vscode.postMessage({ type: "send", text, contextMode: mode, images, mode: modeSel.value });
  images = [];
  renderAttachments();
}

/** The bar above the input: context use of the last reply (agent run pressure, or local chat prompt / window). */
function showContext(/** @type {any} */ c) {
  const bar = $("ctxBar");
  if (!c || typeof c.percent !== "number") {
    bar.hidden = true;
    return;
  }
  const pct = Math.max(0, c.percent);
  const parts = [`ctx ${pct}%`];
  if (c.step) parts.push(`step ${c.step}`);
  if (c.tokens != null && c.window) parts.push(`${c.tokens.toLocaleString()} / ${c.window.toLocaleString()} tok`);
  parts.push(c.source === "agent" ? "agent" : "chat");
  $("ctxText").textContent = parts.join(" · ");
  $("ctxFill").style.width = `${Math.min(100, pct)}%`;
  bar.classList.toggle("warn", pct >= 70 && pct < 90);
  bar.classList.toggle("full", pct >= 90);
  const what = c.source === "agent"
    ? "Context use of the agent run, measured before its last model call. Older tool results are summarized when it fills up."
    : "Prompt tokens of the last reply over the model's context window.";
  bar.title = what + (pct >= 70 ? "\nRun /compact to compress this conversation's context." : "");
  bar.hidden = false;
}

function renderAttachments() {
  attachments.innerHTML = images
    .map((src, i) => `<span class="thumb"><img src="${src}" alt=""><button data-i="${i}" title="Remove">×</button></span>`)
    .join("");
  attachments.hidden = !images.length;
}

function showSlash() {
  const v = input.value;
  if (!/^\/\w*$/.test(v)) return hideSlash();
  const items = SLASH.filter((s) => s.cmd.startsWith(v));
  if (!items.length) return hideSlash();
  slashIndex = Math.min(slashIndex, items.length - 1);
  slashMenu.innerHTML = items
    .map((s, i) => `<div class="slash-item${i === slashIndex ? " sel" : ""}" data-cmd="${s.cmd}"><b>${s.cmd}</b><span>${esc(s.desc)}</span></div>`)
    .join("");
  slashMenu.hidden = false;
}

function hideSlash() {
  slashMenu.hidden = true;
  slashIndex = 0;
}

function pickSlash(/** @type {string} */ cmd) {
  hideSlash();
  if (SLASH.find((x) => x.cmd === cmd)?.now) {
    input.value = "";
    send(cmd, "none");
    return;
  }
  input.value = cmd + " ";
  autoGrow();
  input.focus();
}

// ---------------------------------------------------------------- events

sendBtn.addEventListener("click", () => send());
stopBtn.addEventListener("click", () => vscode.postMessage({ type: "stop" }));

input.addEventListener("input", () => {
  autoGrow();
  showSlash();
});
input.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
  if (!slashMenu.hidden) {
    const items = slashMenu.querySelectorAll(".slash-item");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      slashIndex = (slashIndex + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
      showSlash();
      return;
    }
    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
      e.preventDefault();
      const sel = /** @type {HTMLElement} */ (items[slashIndex]);
      if (sel?.dataset.cmd) pickSlash(sel.dataset.cmd);
      return;
    }
    if (e.key === "Escape") {
      hideSlash();
      return;
    }
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
slashMenu.addEventListener("mousedown", (/** @type {MouseEvent} */ e) => {
  const item = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest(".slash-item"));
  if (item) {
    e.preventDefault();
    pickSlash(item.dataset.cmd || "");
  }
});

input.addEventListener("paste", (/** @type {ClipboardEvent} */ e) => {
  const files = [...(e.clipboardData?.items || [])].filter((it) => it.type.startsWith("image/"));
  if (!files.length) return;
  e.preventDefault();
  if (!visionModel) {
    addMessage("error", "", "<p>The selected model can't see images. Pick a model marked 👁 to send pictures.</p>");
    return;
  }
  for (const item of files) {
    const file = item.getAsFile();
    if (!file) continue;
    const reader = new FileReader();
    reader.onload = () => {
      images.push(String(reader.result));
      renderAttachments();
    };
    reader.readAsDataURL(file);
  }
});
attachments.addEventListener("click", (/** @type {MouseEvent} */ e) => {
  const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest("button"));
  if (!b) return;
  images.splice(Number(b.dataset.i), 1);
  renderAttachments();
});

contextMode.addEventListener("change", () => {
  vscode.setState({ ...(vscode.getState() || {}), contextMode: contextMode.value });
  updateChip();
});
let modelValue = "";
modeSel.addEventListener("change", () => {
  vscode.setState({ ...(vscode.getState() || {}), mode: modeSel.value });
  updateMode();
});
$("leavePipeline").addEventListener("click", () => vscode.postMessage({ type: "leavePipeline" }));
$("pairBtn").addEventListener("click", () => vscode.postMessage({ type: "pair" }));

modelSel.addEventListener("change", () => {
  if (modelSel.value === RELOAD) {
    modelSel.value = modelValue;
    vscode.postMessage({ type: "refreshModels" });
    return;
  }
  modelValue = modelSel.value;
  vscode.postMessage({ type: "setModel", model: modelSel.value });
});
personaSel.addEventListener("change", () => vscode.postMessage({ type: "setPersona", persona: personaSel.value }));

welcome.addEventListener("click", (/** @type {MouseEvent} */ e) => {
  const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest("[data-prompt]"));
  if (b) send(b.dataset.prompt, b.dataset.mode || contextMode.value);
});

messages.addEventListener("click", (/** @type {MouseEvent} */ e) => {
  const btn = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest("button"));
  if (!btn) return;
  const msg = /** @type {HTMLElement | null} */ (btn.closest(".msg"));
  if (btn.classList.contains("regen")) {
    vscode.postMessage({ type: "regenerate" });
    return;
  }
  const perm = /** @type {HTMLElement | null} */ (btn.closest(".perm"));
  if (perm && btn.dataset.decision) {
    perm.querySelectorAll("button").forEach((b) => (/** @type {HTMLButtonElement} */ (b).disabled = true));
    perm.querySelector(".perm-state").textContent = "Sending…";
    vscode.postMessage({ type: "permission", requestId: perm.dataset.request, decision: btn.dataset.decision });
    return;
  }
  if (btn.classList.contains("copy-msg") && msg) {
    const raw = (msg.dataset.raw || "").replace(/^`{3,}\s*tools?\s*\n[\s\S]*?^`{3,}\s*$\n?/gim, "").replace(/\n{3,}/g, "\n\n").trim();
    copy(raw || bodyOf(msg).innerText, btn);
    return;
  }
  if (btn.classList.contains("apply-all") && msg) {
    const blocks = [...msg.querySelectorAll(".code")]
      .filter((b) => b.querySelector(".apply:not(.done)") && b.querySelector(".code-head .target"))
      .map((b) => {
        const el = /** @type {HTMLElement} */ (b);
        return { block: Number(el.dataset.block), info: el.dataset.info || "", code: el.querySelector("code")?.textContent || "" };
      });
    if (!blocks.length) return;
    /** @type {HTMLButtonElement} */ (btn).disabled = true;
    btn.textContent = `Reviewing 1/${blocks.length}…`;
    vscode.postMessage({ type: "applyAll", msgId: Number(msg.dataset.id), blocks });
    return;
  }
  const box = /** @type {HTMLElement | null} */ (btn.closest(".code"));
  if (!box) return;
  const code = box.querySelector("code")?.textContent || "";
  if (btn.classList.contains("copy")) {
    copy(code, btn);
    return;
  }
  const msgId = Number(msg?.dataset.id);
  const block = Number(box.dataset.block);
  if (btn.classList.contains("apply")) {
    btn.textContent = "Reviewing…";
    vscode.postMessage({ type: "apply", msgId, block, info: box.dataset.info || "", code });
  } else if (btn.classList.contains("insert")) {
    vscode.postMessage({ type: "insert", msgId, block, code });
  }
});

/** An answered permission card shrinks to one line; its preview stays behind a toggle. */
function collapsePerm(/** @type {HTMLElement} */ perm) {
  if (perm.classList.contains("answered")) return;
  perm.classList.add("answered");
  perm.querySelectorAll(".perm-actions button").forEach((b) => b.remove());
  const pre = perm.querySelector(".perm-preview");
  if (pre) {
    const details = document.createElement("details");
    details.className = "perm-details";
    details.innerHTML = "<summary>Details</summary>";
    pre.replaceWith(details);
    details.appendChild(pre);
  }
}

function copy(/** @type {string} */ text, /** @type {HTMLElement} */ btn) {
  navigator.clipboard.writeText(text).then(() => {
    const old = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = old), 1200);
  });
}

// ---------------------------------------------------------------- messages from the extension

function handle(/** @type {any} */ msg) {
  switch (msg.type) {
    case "models": {
      const vision = new Set(msg.vision || []);
      const items = msg.models.map((/** @type {string} */ key) => ({ value: key, label: key + (vision.has(key) ? " 👁" : "") }));
      if (msg.selected && !msg.models.includes(msg.selected)) items.push({ value: msg.selected, label: `${msg.selected} (not on server)` });
      const def = msg.loaded ? `Default · ${shortName(msg.loaded)}` : msg.error ? "Server offline" : "Server default";
      fillGrouped(modelSel, [{ value: "", label: def }], items);
      const reload = document.createElement("option");
      reload.value = RELOAD;
      reload.textContent = "⟳ Reload list";
      modelSel.appendChild(reload);
      modelSel.value = modelValue = msg.selected || "";
      modelSel.parentElement.title = msg.error ? `Model — ${msg.error}` : `Model on the Brain Server${(msg.loadedModels || []).length ? ` (loaded: ${msg.loadedModels.join(", ")})` : msg.loaded ? ` (loaded: ${msg.loaded})` : ""}`;
      visionModel = !!msg.selectedVision;
      break;
    }
    case "vision":
      visionModel = !!msg.enabled;
      break;
    case "personas": {
      const [first, ...rest] = msg.items;
      fillGrouped(personaSel, first ? [first] : [], rest);
      personaSel.value = msg.selected || "";
      break;
    }
    case "status":
      statusDot.className = `dot ${msg.online ? "online" : "offline"}`;
      statusDot.title = msg.online ? `Online — ${msg.model}` : "Brain Server offline";
      break;
    case "context":
      contextLabels = { active: msg.active, visible: msg.visible };
      updateChip();
      break;
    case "userMessage": {
      const chip = msg.contextLabel ? `<span class="ctx-chip" title="Context sent">${esc(msg.contextLabel)}</span>` : "";
      const imgs = (msg.images || []).map((/** @type {string} */ s) => `<img class="sent-img" src="${s}" alt="">`).join("");
      addMessage("user", `<span class="who">You</span>${chip}`, `${imgs}<p>${esc(msg.text).replace(/\n/g, "<br>")}</p>`);
      break;
    }
    case "assistantStart":
      currentText = "";
      current = assistantMessage(
        msg,
        msg.loading ? `${TYPING}<span class="loading-note">Loading the model on the server — the first reply can take a while…</span>` : TYPING,
      );
      current.classList.add("live");
      current.querySelector(".steps .phase").textContent = msg.agent ? "Starting the agents…" : "Waiting for the model…";
      setBusy(true);
      refreshRegenerate();
      break;
    case "token":
      currentText += msg.text;
      if (!renderPending) {
        renderPending = true;
        requestAnimationFrame(() => renderCurrent());
      }
      break;
    case "setText":
      // The whole reply so far (agent runs: the live answer can be replaced by its final message).
      currentText = msg.text;
      if (!renderPending) {
        renderPending = true;
        requestAnimationFrame(() => renderCurrent());
      }
      break;
    case "assistantEnd":
      renderCurrent(true);
      if (current) {
        current.classList.remove("live");
        current.dataset.raw = currentText;
        const steps = finishSteps(current);
        if (!currentText.trim() && !msg.failed && !msg.stopped) {
          bodyOf(current).innerHTML = `<p class="muted">${current.classList.contains("agent") ? "The agents finished without a message." : "No answer."}</p>`;
        } else if (!currentText.trim()) {
          bodyOf(current).innerHTML = "";
        }
        const note = msg.stopped ? '<span class="note">Stopped</span>' : msg.note ? `<span class="note">${esc(msg.note)}</span>` : "";
        if (msg.failed && !currentText && !steps) current.remove();
        else current.insertAdjacentHTML("beforeend", assistantFooter(note, fmtStats(msg.stats)));
      }
      current = null;
      setBusy(false);
      refreshRegenerate();
      input.focus();
      break;
    case "auth":
      paired = !!msg.paired;
      SLASH = [
        ...BASE_SLASH.slice(0, -3),
        ...(msg.commands || []).map((/** @type {any} */ c) => ({ cmd: c.cmd, desc: `Switch to the ${c.name} pipeline · ${c.desc}` })),
        ...BASE_SLASH.slice(-3),
      ];
      updateMode();
      break;
    case "contextUse":
      showContext(msg.context);
      break;
    case "pipeline":
      activePipeline = msg.name || null;
      $("pipelinePill").title = activePipeline ? `Pipeline: ${msg.title || activePipeline} — your messages go to it` : "";
      updateMode();
      break;
    case "needPair":
      paired = false;
      updateMode();
      addMessage("error", "", "<p>Agent mode needs this VS Code paired with the Jarvis server. Use <b>Pair device</b> above the input (or <i>Jarvis: Pair Device</i>).</p>");
      break;
    case "phase": {
      const el = messages.querySelector(`.msg[data-id="${msg.id}"] .steps .phase`);
      if (el) el.textContent = msg.text;
      break;
    }
    case "step": {
      const el = /** @type {HTMLElement | null} */ (messages.querySelector(`.msg[data-id="${msg.id}"]`));
      if (!el) break;
      addStep(el, msg.step);
      scrollDown();
      break;
    }
    case "permission": {
      const host = messages.querySelector(`.msg[data-id="${msg.id}"]`) || current;
      if (!host) break;
      const preview = (msg.preview || []).join("\n");
      host.querySelector(".msg-body")?.insertAdjacentHTML(
        "afterend",
        `<div class="perm" data-request="${esc(msg.requestId)}"><div class="perm-head">Jarvis wants to run <b>${esc(msg.tool)}</b></div>` +
          (preview ? `<pre class="perm-preview">${esc(preview)}</pre>` : "") +
          (msg.needsTotp ? '<div class="muted">This tool needs an authenticator code: answer it in the web UI.</div>' : "") +
          `<div class="perm-actions"><button data-decision="yes">Allow</button><button class="secondary" data-decision="always" title="Allow this tool for the rest of the run">Always</button>` +
          `<button class="secondary" data-decision="no">Deny</button><span class="perm-state"></span></div></div>`,
      );
      stickToBottom = true;
      scrollDown();
      break;
    }
    case "permissionAnswered": {
      const perm = messages.querySelector(`.perm[data-request="${msg.requestId}"]`);
      if (!perm) break;
      perm.querySelectorAll("button").forEach((/** @type {HTMLButtonElement} */ b) => (b.disabled = true));
      const d = msg.decision === "n" || msg.decision === "no" ? "Denied" : msg.decision === "a" || msg.decision === "always" ? "Allowed for this run" : "Allowed";
      perm.querySelector(".perm-state").textContent = d;
      perm.classList.add(d === "Denied" ? "denied" : "allowed");
      collapsePerm(perm);
      break;
    }
    case "applied": {
      const box = messages.querySelector(`.msg[data-id="${msg.msgId}"] .code[data-block="${msg.block}"]`);
      const btn = box?.querySelector(msg.inserted ? ".insert" : ".apply");
      if (btn) {
        btn.textContent = msg.ok ? (msg.inserted ? "Inserted ✓" : "Applied ✓") : msg.inserted ? "Insert" : "Apply";
        btn.classList.toggle("done", !!msg.ok);
      }
      break;
    }
    case "applyAllProgress": {
      const btn = messages.querySelector(`.msg[data-id="${msg.msgId}"] .apply-all`);
      if (!btn) break;
      if (msg.done) {
        btn.textContent = `Applied ${msg.applied}/${msg.total}${msg.applied === msg.total ? " ✓" : ""}`;
        btn.classList.toggle("done", msg.applied === msg.total);
        /** @type {HTMLButtonElement} */ (btn).disabled = msg.applied === msg.total;
      } else {
        btn.textContent = `Reviewing ${msg.index + 1}/${msg.total}…`;
      }
      break;
    }
    case "error":
      addMessage("error", "", `<p>${esc(msg.message).replace(/\n/g, "<br>")}</p>`);
      break;
    case "truncate": {
      // Regenerate: drop everything after the last user message.
      const all = [...messages.querySelectorAll(".msg")];
      const lastUser = all.map((el) => el.classList.contains("user")).lastIndexOf(true);
      all.slice(lastUser + 1).forEach((el) => el.remove());
      break;
    }
    case "cleared":
      messages.querySelectorAll(".msg").forEach((/** @type {Element} */ el) => el.remove());
      welcome.hidden = false;
      current = null;
      setBusy(false);
      break;
    case "restore":
      handle({ type: "cleared" });
      for (const item of msg.items) {
        if (item.role === "user") handle({ type: "userMessage", text: item.text, contextLabel: item.contextLabel });
        else if (item.role === "assistant") {
          const el = assistantMessage(item, item.text.trim() ? render(item.text, true) : "");
          el.dataset.raw = item.text;
          finishSteps(el);
          el.insertAdjacentHTML("beforeend", assistantFooter("", fmtStats(item.stats)));
        }
      }
      welcome.hidden = msg.items.length > 0;
      refreshRegenerate();
      scrollDown(true);
      break;
  }
}

window.addEventListener("message", (event) => handle(event.data));

updateChip();
updateMode();
autoGrow();
vscode.postMessage({ type: "ready" });
