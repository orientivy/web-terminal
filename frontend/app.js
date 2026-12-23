"use strict";

const $ = (selector) => document.querySelector(selector);

const workspace = $("#workspace");
const statusText = $("#statusText");
const DEFAULT_FONT_SIZE = 16;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 32;
const TERMINAL_FONT_FAMILY = "'JetBrains Mono Local', 'Cascadia Code', 'JetBrains Mono', Consolas, 'Microsoft YaHei', monospace";
const HELP_DEFAULT_FONT_SIZE = 14;
const HELP_MIN_FONT_SIZE = 11;
const HELP_MAX_FONT_SIZE = 28;
const state = {
  layout: "single",
  active: 0,
  focused: null,
  panes: [],
  groups: [],
  settings: {
    title: "Web Terminal",
    logo: "",
	font_size: DEFAULT_FONT_SIZE,
  },
  editingCommandId: null,
  editingGroupId: null,

  history: loadHistory(),
};

// 1. PyCharm Darcula 级全语法高亮引擎
// ----------------------------

// ----------------------------
// 1. PyCharm Darcula 级全语法高亮引擎（单遍正则，无占位符乱码）
// ----------------------------

const RESET_STYLE = "\x1b[22;24;39m";

// 按优先级合并为单遍匹配规则：先匹配到的 Token 不会再被后续规则二次替换，彻底杜绝占位符乱码
const MASTER_HIGHLIGHT_REGEX = new RegExp(
  [
    // 1. URL 链接
    "(?<url>https?:\\/\\/[^\\s\"'<>\\x00-\\x1f]+)",
    // 2. IPv4 地址与端口
    "(?<ip>\\b(?:\\d{1,3}\\.){3}\\d{1,3}(?::\\d{1,5})?\\b)",
    // 3. Windows / Unix 文件路径与常见代码/配置文件名
    "(?<path>(?:[a-zA-Z]:\\\\|\\.{1,2}\\\\)[^\\s\"'<>|:*?\\x00-\\x1f]+>?|\\b[\\w.-]+\\.(?:py|js|html|css|json|sql|db|txt|log|md|sh|bat|ps1|exe|yml|yaml|toml|ini)\\b)",
    // 4. 双引号 / 单引号字符串
    "(?<str>\"[^\"\\r\\n\\x00-\\x1f]*\"|'[^'\\r\\n\\x00-\\x1f]*')",
    // 5. 错误 / 异常 / 失败 / 4xx-5xx 状态码
    "(?<err>\\b(?:ERROR|FATAL|CRITICAL|EXCEPTION|FAILED|FAILURE|DENIED|REFUSED|TIMEOUT|UNREACHABLE|Traceback|Error|False|None|null|404|500|502|503)\\b)",
    // 6. 警告 / 提示 / 3xx 状态码
    "(?<warn>\\b(?:WARN|WARNING|DEPRECATED|CAUTION|RETRY|SKIPPED|INVALID|Warning|301|302|304)\\b)",
    // 7. 成功 / 正常 / 2xx 状态码
    "(?<ok>\\b(?:SUCCESS|SUCCEEDED|OK|PASSED|CONNECTED|ACTIVE|RUNNING|READY|DONE|True|200|201)\\b)",
    // 8. 常用 CLI 工具、系统命令与日志级别
    "(?<kw>\\b(?:python|pythonw|pip|git|npm|npx|node|uvicorn|fastapi|docker|kubectl|cd|dir|ls|mkdir|rmdir|del|copy|xcopy|move|type|echo|cls|ping|ipconfig|netstat|tracert|nslookup|curl|tasklist|taskkill|systeminfo|where|findstr|set|help|INFO|DEBUG|NOTICE|STARTING|LISTENING|GET|POST|PUT|DELETE)\\b)",
    // 9. 命令行参数标志（如 --version, -ano）
    "(?<flag>(?<=\\s|^)--?[a-zA-Z0-9_-]+)",
    // 10. 数字、版本号与单位
    "(?<num>\\b\\d+(?:\\.\\d+)*(?:ms|s|KB|MB|GB|B|%)?\\b)",
  ].join("|"),
  "g"
);

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const ANSI_SPLIT_REGEX = /(\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[@-Z\\-_])/g;
function highlightPlainSegment(text) {
  if (!text) return text;

  return text.replace(MASTER_HIGHLIGHT_REGEX, (match, ...args) => {
    const groups = args[args.length - 1];
    if (!groups) return match;

    if (groups.url || groups.ip) return `\x1b[4;34m${match}\x1b[24;39m`;
    if (groups.path) return `\x1b[36m${match}${RESET_STYLE}`;
    if (groups.str) return `\x1b[32m${match}${RESET_STYLE}`;
    if (groups.err) return `\x1b[1;31m${match}${RESET_STYLE}`;
    if (groups.warn) return `\x1b[1;33m${match}${RESET_STYLE}`;
    if (groups.ok) return `\x1b[1;32m${match}${RESET_STYLE}`;
    if (groups.kw) return `\x1b[35m${match}${RESET_STYLE}`;
    if (groups.flag) return `\x1b[94m${match}${RESET_STYLE}`;
    if (groups.num) return `\x1b[96m${match}${RESET_STYLE}`;
    return match;
  });
}

function highlightTerminalOutput(rawText) {
  if (!rawText) return rawText;

  // 1. 遇到全屏备用缓冲区（vim/htop）、清屏、或光标绝对定位/保存恢复指令时，直接原样输出，绝对不破坏原生排版
  if (/\x1b\[\?1049[hl]|\x1b\[2J|\x1b\[\d*(?:;\d*)?[Hf]|\x1b[78]/.test(rawText)) {
    return rawText;
  }

  // 2. 如果当前终端已经处于 IPython / Python / MySQL 等自带高亮的交互式程序中，跳过前端正则染色
  const parts = rawText.split(ANSI_SPLIT_REGEX);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = highlightPlainSegment(parts[i]);
  }
  return parts.join("");
}




// ----------------------------
// 2. 历史记录持久化
// ----------------------------

function loadHistory() {
  try {
    const data = JSON.parse(localStorage.getItem("web-terminal-history") || "[]");
    return Array.isArray(data)
      ? data.filter((item) => typeof item === "string").slice(0, 300)
      : [];
  } catch {
    return [];
  }
}

function saveHistory(command) {
  const value = command.trim();
  if (!value || value.length > 5000) {
    return;
  }

  state.history = [
    value,
    ...state.history.filter((item) => item !== value),
  ].slice(0, 300);

  try {
    localStorage.setItem("web-terminal-history", JSON.stringify(state.history));
  } catch {
    setStatus("无法保存历史命令：浏览器存储不可用或已满");
  }
}

function setStatus(message) {
  if (statusText) {
    statusText.textContent = message;
  }
}

async function api(path, options = {}) {
  const request = {
    method: options.method || "GET",
    headers: {},
  };

  if (options.body !== undefined) {
    request.headers["Content-Type"] = "application/json";
    request.body = JSON.stringify(options.body);
  }

  const response = await fetch(path, request);
  let result = null;

  try {
    result = await response.json();
  } catch {
    result = null;
  }

  if (!response.ok) {
    const detail = result && result.detail;
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0];
      const field = Array.isArray(first.loc) ? first.loc.slice(1).join(".") : "";
      throw new Error(`参数校验失败 [${field}]：${first.msg}`);
    }
    throw new Error(typeof detail === "string" ? detail : `请求失败：${response.status}`);
  }

  return result;
}


function reportError(error) {
  console.error(error);
  alert(error.message || String(error));
}

function closeDialog(id) {
  const dialog = document.getElementById(id);
  if (dialog) {
    dialog.classList.remove("dialog-fullscreen");
    const fsBtn = dialog.querySelector("[id$='FullscreenBtn']");
    if (fsBtn) {
      fsBtn.textContent = "□ 全屏";
      fsBtn.title = "全屏显示";
    }
    if (dialog.open) {
      dialog.close();
    }
  }
}


function showDialog(dialog) {
  if (dialog && !dialog.open) {
    dialog.showModal();
  }
}

document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => {
    closeDialog(button.dataset.close);
  });
});

// ----------------------------
// 3. 分屏与终端通信核心
// ----------------------------

function visibleCount() {
  if (state.layout === "single") return 1;
  if (state.layout === "grid") return 4;
  return 2;
}

function activePane() {
  return state.panes[state.active];
}

function sendMessage(pane, message) {
  if (!pane || pane.socket.readyState !== WebSocket.OPEN) {
    if (message.type !== "resize") {
      setStatus("终端未连接，无法发送");
    }
    return false;
  }

  pane.socket.send(JSON.stringify(message));
  return true;
}

function sendInput(pane, data) {
  return sendMessage(pane, {
    type: "input",
    data,
  });
}

function updatePredictionButton() {
  const pane = activePane();
  const enabled = Boolean(pane && pane.tracking);
  const button = $("#predictionButton");
  if (button) {
    button.textContent = `历史预测：${enabled ? "开" : "关"}`;
    button.classList.toggle("active", enabled);
  }
}

function clearTracking(pane) {
  pane.tracking = true;
  pane.input = "";
  pane.draftInput = "";
  pane.historyIndex = -1;
  pane.ghostText = "";
  pane.ghost.textContent = "";

  if (pane.index === state.active) {
    updatePredictionButton();
  }
}

function activatePane(index, focusTerminal = true) {
  const pane = state.panes[index];
  if (!pane || pane.element.hidden) {
    return;
  }

  state.active = index;

  for (const item of state.panes) {
    item.element.classList.toggle("active", item.index === index);
  }

  updatePredictionButton();

  if (focusTerminal) {
    pane.term.focus();
  }
}

function layoutPanes() {
  const count = visibleCount();

  if (state.focused !== null && state.focused >= count) {
    state.focused = null;
  }

  if (state.active >= count) {
    state.active = 0;
  }

  workspace.className = `workspace layout-${state.layout}`;

  if (state.focused !== null) {
    workspace.classList.add("focused");
    state.active = state.focused;
  }

  for (const pane of state.panes) {
    const visible = state.focused !== null
      ? pane.index === state.focused
      : pane.index < count;

    pane.element.hidden = !visible;
    pane.element.classList.toggle("focused", pane.index === state.focused);
    pane.maxButton.textContent = pane.index === state.focused ? "❐" : "□";
    pane.maxButton.title = pane.index === state.focused ? "还原" : "最大化";
    pane.element.classList.toggle("active", pane.index === state.active);
  }

  document.querySelectorAll(".layout-btn").forEach((button) => {
    button.classList.toggle("active", button.dataset.layout === state.layout);
  });

  updatePredictionButton();

  requestAnimationFrame(() => {
    fitVisible();
    const pane = activePane();
    if (pane && !pane.element.hidden) {
      pane.term.focus();
    }
  });
}

function toggleFocus() {
  if (visibleCount() === 1 && state.focused === null) {
    return;
  }
  state.focused = state.focused === null ? state.active : null;
  layoutPanes();
}
function fitPane(pane) {
  if (pane.element.hidden) {
    return;
  }

  // 容器宽高为 0 时（如刚切换布局尚未渲染）跳过，避免发出极小行列数
  if (pane.wrap.clientWidth < 40 || pane.wrap.clientHeight < 40) {
    return;
  }

  try {
    pane.fit.fit();

    const cols = Math.max(20, pane.term.cols);
    const rows = Math.max(4, pane.term.rows);

    sendMessage(pane, {
      type: "resize",
      rows,
      cols,
    });

    positionGhost(pane);
  } catch (error) {
    console.error("Terminal resize failed:", error);
  }
}



function fitVisible() {
  for (const pane of state.panes) {
    if (!pane.element.hidden) {
      fitPane(pane);
    }
  }
}

let fitTimer = null;
function scheduleFit() {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(fitVisible, 40);
}

window.addEventListener("resize", scheduleFit);
const resizeObserver = new ResizeObserver(scheduleFit);
resizeObserver.observe(workspace);

// ----------------------------
// 4. 近十条历史自动补全（Ghost Text）
// ----------------------------

function predictionCandidate(pane) {
  if (!pane.tracking || !pane.input) {
    return "";
  }

  const recentTen = state.history.slice(0, 10);
  const shortcutCandidates = state.groups.flatMap((group) =>
    group.commands
      .map((command) => command.content)
      .filter((content) => !content.includes("\n") && !content.includes("\r")),
  );

  const candidates = [...recentTen, ...shortcutCandidates];
  const lowerInput = pane.input.toLowerCase();

  const match = candidates.find(
    (candidate) =>
      candidate.toLowerCase().startsWith(lowerInput) &&
      candidate.length > pane.input.length,
  );

  return match ? match.slice(pane.input.length) : "";
}
  function isAtSystemShellPrompt(pane) {
    try {
      // 如果处于全屏备用缓冲区（如 vim、htop、less），直接交还给原生程序
      if (pane.term.buffer.active.type === "alternate") {
        return false;
      }

      const buffer = pane.term.buffer.active;
      const lineObj = buffer.getLine(buffer.baseY + buffer.cursorY);
      if (!lineObj) return false;

      const lineText = lineObj.translateToString(true);

      // 常见交互式子程序提示符特征（ipython / python / mysql / node / pdb 等）
      if (/^\s*(In \[\d+\]:|>>>|\.\.\.|mysql>|mariadb>|sqlite>|\(Pdb\)|>>>\s)/.test(lineText)) {
        return false;
      }

      // 匹配 Windows CMD (C:\...>)、PowerShell (PS C:\...>) 或 Linux/macOS Shell ($ / # / %)
      return /^(?:PS\s+)?[a-zA-Z]:\\[^>]*>|^(?:[\w.-]+@[\w.-]+[:\s~\/]|[$#%])\s*/.test(lineText);
    } catch {
      return false;
    }
  }
function positionGhost(pane) {
  if (!isAtSystemShellPrompt(pane)) {
    pane.ghostText = "";
    pane.ghost.textContent = "";
    return;
  }

  const text = predictionCandidate(pane);
  pane.ghostText = text;
  pane.ghost.textContent = text;

  if (!text || pane.element.hidden) {
    return;
  }

  const screen = pane.element.querySelector(".xterm-screen");
  if (!screen) {
    pane.ghost.textContent = "";
    return;
  }

  const screenRect = screen.getBoundingClientRect();
  const wrapRect = pane.wrap.getBoundingClientRect();

  const cellWidth = screenRect.width / pane.term.cols;
  const cellHeight = screenRect.height / pane.term.rows;

  const cursorX = pane.term.buffer.active.cursorX;
  const cursorY = pane.term.buffer.active.cursorY;
  const remainingColumns = pane.term.cols - cursorX;

  pane.ghost.style.left = `${screenRect.left - wrapRect.left + cursorX * cellWidth}px`;
  pane.ghost.style.top = `${screenRect.top - wrapRect.top + cursorY * cellHeight}px`;
  pane.ghost.style.width = `${Math.max(0, remainingColumns * cellWidth)}px`;
  pane.ghost.style.height = `${cellHeight}px`;
  pane.ghost.style.lineHeight = `${cellHeight}px`;
  pane.ghost.style.fontSize = `${pane.term.options.fontSize}px`;
  pane.ghost.style.fontFamily = pane.term.options.fontFamily;
}

function updateTrackedInput(pane, data) {
  if (!pane.tracking) {
    return;
  }

  // 如果当前处于 ipython / python / mysql 等子程序交互中，不记录到系统 Shell 历史
  if (!isAtSystemShellPrompt(pane)) {
    pane.input = "";
    pane.ghostText = "";
    pane.ghost.textContent = "";
    return;
  }


  if (data === "\r") {
    saveHistory(pane.input);
    clearTracking(pane);
    return;
  }

  if (data === "\x7f" || data === "\b") {
    pane.input = [...pane.input].slice(0, -1).join("");
    pane.historyIndex = -1;
    return;
  }

  if (!/[\x00-\x1f\x7f]/.test(data)) {
    pane.input += data;
    pane.historyIndex = -1;
    return;
  }

  clearTracking(pane);
}

// ----------------------------
// 5. 创建终端分屏实例
// ----------------------------
function createPane(index) {
  const element = document.createElement("section");
  element.className = "pane";
  element.hidden = index !== 0;

  const header = document.createElement("div");
  header.className = "pane-header";

  const dot = document.createElement("span");
  dot.className = "dot";

  const title = document.createElement("span");
  title.className = "pane-title";
  title.textContent = `Terminal #${index + 1}`;

  const badge = document.createElement("span");
  badge.className = "focus-badge";
  badge.textContent = "全屏聚焦中";

  const actions = document.createElement("span");
  actions.className = "pane-actions";

  const maxButton = document.createElement("button");
  maxButton.className = "btn small";
  maxButton.textContent = "□";
  maxButton.title = "最大化";

  actions.appendChild(maxButton);
  header.append(dot, title, badge, actions);

  const wrap = document.createElement("div");
  wrap.className = "terminal-wrap";

  const terminalElement = document.createElement("div");
  terminalElement.className = "terminal";

  const ghost = document.createElement("div");
  ghost.className = "ghost";

  wrap.append(terminalElement, ghost);
  element.append(header, wrap);
  workspace.appendChild(element);

  const term = new Terminal({
    cursorBlink: true,
	convertEol: true, 
    fontSize: 16,
    lineHeight: 1.25,
    letterSpacing: 0.4,
    fontFamily: "'JetBrains Mono Local', 'Cascadia Code', 'JetBrains Mono', Consolas, 'Microsoft YaHei', monospace",
    scrollback: 20000,
    scrollSensitivity: 3,
    scrollOnUserInput: true,
    allowProposedApi: false,
     theme: {
      background: "#1e1f22",
      foreground: "#bcbec4",
      cursor: "#ced0d6",
      cursorAccent: "#1e1f22",
      selectionBackground: "#214283",
      black: "#1e1f22",
      red: "#f75464",
      green: "#6aab73",
      yellow: "#e5c07b",
      blue: "#56a8f5",
      magenta: "#c77dbb",
      cyan: "#2aacb8",
      white: "#bcbec4",
      brightBlack: "#5a5d63",
      brightRed: "#fa7db8",
      brightGreen: "#85c46c",
      brightYellow: "#f2c55c",
      brightBlue: "#70aeff",
      brightMagenta: "#cf8e6d",
      brightCyan: "#42c3d4",
      brightWhite: "#dfe1e5",
    },

  });

  const fit = new FitAddon.FitAddon();
  const webLinks = new WebLinksAddon.WebLinksAddon();

  term.loadAddon(fit);
  term.loadAddon(webLinks);
  term.open(terminalElement);
  wrap.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();

      if (event.deltaY < 0) {
        setTerminalFontSize(state.settings.font_size + 1);
      } else if (event.deltaY > 0) {
        setTerminalFontSize(state.settings.font_size - 1);
      }
    },
    { passive: false }
  );

  fit.fit();
  
  const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
  const initRows = Math.max(4, term.rows || 24);
  const initCols = Math.max(20, term.cols || 80);
  const socket = new WebSocket(
    `${wsProtocol}//${location.host}/ws/terminal?rows=${initRows}&cols=${initCols}`
  );
  socket.binaryType = "arraybuffer";

  const pane = {
    index,
    element,
    wrap,
    ghost,
    term,
    fit,
    socket,
    maxButton,
    tracking: true,
    input: "",
    draftInput: "",
    historyIndex: -1,
    ghostText: "",
  };

  element.addEventListener("pointerdown", () => {
    activatePane(index, false);
  });

  maxButton.addEventListener("click", (event) => {
    event.stopPropagation();
    activatePane(index, false);
    toggleFocus();
  });

  // 输出微缓冲器：防止 Windows ConPTY 把单个单词拆成两个网络包导致高亮失效
    // 输出微缓冲器：防止 Windows ConPTY 把单个单词或 ANSI 控制符拆成两个网络包
  let writeBuffer = "";
  let flushTimer = null;

  // 匹配末尾未闭合的 ANSI 转义序列（如 "\x1b" 或 "\x1b[12;"）
  const INCOMPLETE_ANSI_TAIL = /\x1b(?:\[[0-9;?]*[ -/]*|\][^\x07\x1b]*|[PX^_][^\x1b]*)?$/;

  function flushTerminalBuffer() {
    flushTimer = null;
    if (!writeBuffer) return;

    let chunk = writeBuffer;
    let remainder = "";

    // 如果末尾有残缺的 ANSI 序列，留到下一帧再处理，防止光标定位序列被破坏
    const tailMatch = chunk.match(INCOMPLETE_ANSI_TAIL);
    if (tailMatch) {
      remainder = tailMatch[0];
      chunk = chunk.slice(0, -remainder.length);
    }

    writeBuffer = remainder;

    if (chunk) {
      term.write(highlightTerminalOutput(chunk), () => {
        positionGhost(pane);
      });
    }
  }

  function enqueueOutput(text) {
    writeBuffer += text;
    if (writeBuffer.includes("\n") || writeBuffer.length > 512) {
      if (flushTimer) clearTimeout(flushTimer);
      flushTerminalBuffer();
    } else if (!flushTimer) {
      flushTimer = setTimeout(flushTerminalBuffer, 16);
    }
  }


  socket.addEventListener("open", () => {
    if (pane.index === state.active) {
      setStatus(`Terminal #${index + 1} 已连接`);
    }
    if (!pane.element.hidden) {
      fitPane(pane);
	  // 等待字体与布局完全稳定后再次同步尺寸，消除初始 24x80 错位
	  setTimeout(() => fitPane(pane), 120);
    }
  });

  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) {
      const text = utf8Decoder.decode(new Uint8Array(event.data), { stream: true });
      enqueueOutput(text);
      return;
    }

    try {
      const message = JSON.parse(event.data);
      if (message.type === "output") {
        enqueueOutput(message.data);
      } else if (message.type === "error") {
        term.writeln(`\r\n\x1b[1;31m${message.message}\x1b[0m`);
      }
    } catch (error) {
      console.error(error);
    }
  });

  socket.addEventListener("close", () => {
    flushTerminalBuffer();
    clearTracking(pane);
    term.writeln("\r\n\x1b[31m[终端连接已关闭]\x1b[0m");
    setStatus(`Terminal #${index + 1} 已断开；刷新页面可重新创建会话`);
  });

  socket.addEventListener("error", () => {
    setStatus(`Terminal #${index + 1} 连接错误`);
  });


  term.onData((data) => {
    updateTrackedInput(pane, data);
    sendInput(pane, data);
    requestAnimationFrame(() => {
      positionGhost(pane);
    });
  });

  function replaceCurrentLine(pane, newText) {
    const charCount = [...pane.input].length;
    const backspaces = "\b".repeat(charCount);

    pane.input = newText;
    pane.ghostText = "";
    pane.ghost.textContent = "";

    sendInput(pane, backspaces + newText);
  }
  // 自动检测当前终端光标所在行是否处于系统 Shell 主提示符（如 C:\...> 或 PS ...> 或 $/#）


  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") {
      return true;
    }

    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "e") {
      event.preventDefault();
      openEditor();
      return false;
    }

    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "z") {
      event.preventDefault();
      toggleFocus();
      return false;
    }

    if (event.key === "Escape" && state.focused !== null) {
      event.preventDefault();
      state.focused = null;
      layoutPanes();
      return false;
    }

    if (pane.tracking && event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "r") {
      event.preventDefault();
      openHistory();
      return false;
    }

    if (pane.tracking && event.key === "ArrowRight" && pane.ghostText) {
      event.preventDefault();
      const accepted = pane.ghostText;
      pane.input += accepted;
      pane.ghostText = "";
      pane.ghost.textContent = "";
      sendInput(pane, accepted);
      return false;
    }

    // 上方向键：仅在系统 Shell 提示符下由前端翻阅历史；进入 ipython/python/vim 时透传给子程序原生处理
    if (pane.tracking && event.key === "ArrowUp") {
      if (!isAtSystemShellPrompt(pane)) {
        clearTracking(pane);
        return true; // 透传给 ipython / python / vim 原生历史
      }

      if (state.history.length > 0) {
        event.preventDefault();
        if (pane.historyIndex === -1) {
          pane.draftInput = pane.input;
        }
        if (pane.historyIndex < state.history.length - 1) {
          pane.historyIndex += 1;
          replaceCurrentLine(pane, state.history[pane.historyIndex]);
        }
        return false;
      }
    }

    // 下方向键：同理，在子程序内直接透传
    if (pane.tracking && event.key === "ArrowDown") {
      if (!isAtSystemShellPrompt(pane)) {
        clearTracking(pane);
        return true;
      }

      if (pane.historyIndex >= 0) {
        event.preventDefault();
        if (pane.historyIndex > 0) {
          pane.historyIndex -= 1;
          replaceCurrentLine(pane, state.history[pane.historyIndex]);
        } else {
          pane.historyIndex = -1;
          replaceCurrentLine(pane, pane.draftInput);
        }
        return false;
      }
    }


    if (
      pane.tracking &&
      (event.key === "ArrowLeft" ||
        event.key === "Home" ||
        event.key === "End" ||
        event.key === "Delete" ||
        event.key === "Tab")
    ) {
      clearTracking(pane);
    }

    return true;
  });

  return pane;
}

function sendCommand(content, autoEnter) {
  const pane = activePane();
  if (!pane || pane.socket.readyState !== WebSocket.OPEN) {
    setStatus("当前终端未连接");
    return;
  }

  clearTracking(pane);

  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  pane.term.paste(normalized);

  if (autoEnter) {
    if (!normalized.includes("\n")) {
      saveHistory(normalized);
    }
    sendInput(pane, "\r");
  } else {
    if (!normalized.includes("\n")) {
      pane.input = normalized;
    }
  }

  pane.term.scrollToBottom();
  pane.term.focus();
}

function setLayout(layout) {
  state.layout = layout;
  state.focused = null;
  layoutPanes();
}

document.querySelectorAll(".layout-btn").forEach((button) => {
  button.addEventListener("click", () => {
    setLayout(button.dataset.layout);
  });
});

if ($("#predictionButton")) {
  $("#predictionButton").addEventListener("click", () => {
    const pane = activePane();
    if (!pane) return;

    pane.tracking = !pane.tracking;
    pane.input = "";
    pane.draftInput = "";
    pane.historyIndex = -1;
    pane.ghostText = "";
    pane.ghost.textContent = "";
    updatePredictionButton();

    setStatus(
      pane.tracking
        ? "历史预测与上下键翻页已开启"
        : "已暂停前端历史接管（上下键还原为原生控制）",
    );
    pane.term.focus();
  });
}
let saveFontSizeTimer = null;

function persistFontSizeToDb(fontSize) {
  clearTimeout(saveFontSizeTimer);
  saveFontSizeTimer = setTimeout(async () => {
    try {
      await api("/api/settings", {
        method: "PUT",
        body: { font_size: fontSize },
      });
    } catch (error) {
      console.error("保存字号到数据库失败:", error);
    }
  }, 300);
}

function applyFontSizeToPanes(fontSize) {
  const resetBtn = $("#fontResetBtn");
  if (resetBtn) {
    resetBtn.textContent = `${fontSize}px`;
  }

  for (const pane of state.panes) {
    if (pane.term.options.fontSize !== fontSize) {
      pane.term.options.fontSize = fontSize;
    }
  }

  fitVisible();
}

function setTerminalFontSize(nextSize, persist = true) {
  const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(nextSize)));
  if (clamped === state.settings.font_size && $("#fontResetBtn")?.textContent === `${clamped}px`) {
    return;
  }

  state.settings.font_size = clamped;
  applyFontSizeToPanes(clamped);
  setStatus(`终端字号：${clamped}px`);

  if (persist) {
    persistFontSizeToDb(clamped);
  }
}

if ($("#fontDecreaseBtn")) {
  $("#fontDecreaseBtn").addEventListener("click", () => {
    setTerminalFontSize(state.settings.font_size - 1);
    activePane()?.term.focus();
  });
}

if ($("#fontIncreaseBtn")) {
  $("#fontIncreaseBtn").addEventListener("click", () => {
    setTerminalFontSize(state.settings.font_size + 1);
    activePane()?.term.focus();
  });
}

if ($("#fontResetBtn")) {
  $("#fontResetBtn").addEventListener("click", () => {
    setTerminalFontSize(DEFAULT_FONT_SIZE);
    activePane()?.term.focus();
  });
}

// ----------------------------
// 6. 品牌设置
// ----------------------------

function renderSettings() {
  document.title = state.settings.title;
  if ($("#brandTitle")) {
    $("#brandTitle").textContent = state.settings.title;
  }
  const savedSize = Number(state.settings.font_size) || DEFAULT_FONT_SIZE;
  state.settings.font_size = savedSize;
  applyFontSizeToPanes(savedSize);
  
  const logo = $("#brandLogo");
  if (!logo) return;
  logo.replaceChildren();

  if (state.settings.logo) {
    const image = document.createElement("img");
    image.alt = "Logo";
    image.src = state.settings.logo;
    image.addEventListener("error", () => {
      logo.textContent = ">_";
    });
    logo.appendChild(image);
  } else {
    logo.textContent = ">_";
  }
}

async function loadSettings() {
  state.settings = await api("/api/settings");
  renderSettings();
}

function openSettings() {
  $("#settingsTitle").value = state.settings.title;
  $("#settingsLogoUrl").value = state.settings.logo.startsWith("data:") ? "" : state.settings.logo;
  $("#settingsLogoFile").value = "";
  showDialog($("#settingsDialog"));
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result));
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(file);
  });
}

if ($("#brandButton")) $("#brandButton").addEventListener("click", openSettings);
if ($("#settingsButton")) $("#settingsButton").addEventListener("click", openSettings);

if ($("#saveSettingsButton")) {
  $("#saveSettingsButton").addEventListener("click", async () => {
    try {
      const title = $("#settingsTitle").value.trim() || "Web Terminal";
      const file = $("#settingsLogoFile").files[0];
      let logo = $("#settingsLogoUrl").value.trim();

      if (file) {
        const allowed = ["image/png", "image/jpeg", "image/svg+xml"];
        if (!allowed.includes(file.type)) {
          throw new Error("请选择 PNG、JPG 或 SVG 图片");
        }
        if (file.size > 1_000_000) {
          throw new Error("图片不能超过 1 MB");
        }
        logo = await readFileAsDataURL(file);
      } else if (!logo && state.settings.logo.startsWith("data:")) {
        if (confirm("当前使用上传的图片。确定移除并恢复默认图标？")) {
          logo = "";
        } else {
          logo = state.settings.logo;
        }
      }

      await api("/api/settings", {
        method: "PUT",
        body: { title, logo },
      });

      await loadSettings();
      closeDialog("settingsDialog");
      setStatus("品牌设置已保存");
    } catch (error) {
      reportError(error);
    }
  });
}

// ----------------------------
// 7. 快捷命令（同时兼容顶部/底部栏与 Xshell 侧边栏）
// ----------------------------

// ----------------------------
// 7. 多层文件夹快捷命令树 (Xshell / PyCharm 风格)
// ----------------------------

function commandPreview(content) {
  return content.replace(/\s+/g, " ").trim();
}

// 规范化路径（去除首尾斜杠）
function normalizePath(path) {
  return String(path || "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
}
// 记录已展开的文件夹路径与首次加载标记
let expandedGroups = new Set(
  JSON.parse(localStorage.getItem("xshell-expanded-paths-v2") || "[]")
);
let isFirstGroupLoad = localStorage.getItem("xshell-expanded-paths-v2") === null;

function saveExpandedGroups() {
  localStorage.setItem("xshell-expanded-paths-v2", JSON.stringify([...expandedGroups]));
}


// 文件夹自定义排序权重持久化
let folderOrderMap = JSON.parse(localStorage.getItem("xshell-folder-order") || "{}");

function saveFolderOrder() {
  localStorage.setItem("xshell-folder-order", JSON.stringify(folderOrderMap));
}
// 快捷命令自定义排序权重持久化
let commandOrderMap = JSON.parse(localStorage.getItem("xshell-command-order") || "{}");

function saveCommandOrder() {
  localStorage.setItem("xshell-command-order", JSON.stringify(commandOrderMap));
}

function compareCommands(a, b) {
  const orderA = commandOrderMap[a.id];
  const orderB = commandOrderMap[b.id];
  if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
    return orderA - orderB;
  }
  if (orderA !== undefined && orderB === undefined) return -1;
  if (orderA === undefined && orderB !== undefined) return 1;
  return a.id - b.id;
}

function compareFolders(a, b) {
  const orderA = folderOrderMap[a.fullPath];
  const orderB = folderOrderMap[b.fullPath];
  if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
    return orderA - orderB;
  }
  if (orderA !== undefined && orderB === undefined) return -1;
  if (orderA === undefined && orderB !== undefined) return 1;
  return a.shortName.localeCompare(b.shortName, "zh-CN");
}

// 获取所有文件夹的完整路径列表（包含隐式中间父目录），按自定义顺序排列
function getAllFolderPaths() {
  const pathSet = new Set();
  for (const g of state.groups) {
    const parts = normalizePath(g.name).split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      pathSet.add(acc);
    }
  }
  return [...pathSet].sort((a, b) => {
    const nameA = a.split("/").pop();
    const nameB = b.split("/").pop();
    return compareFolders({ fullPath: a, shortName: nameA }, { fullPath: b, shortName: nameB });
  });
}

// 填充层级下拉框（支持缩进显示多层目录）
// 填充层级下拉框（严格按树形层级顺序排列，确保子文件夹紧跟在所属父文件夹下方）
function fillGroupSelect(select, selectedId = null) {
  if (!select) return;
  select.replaceChildren();

  // 1. 构建完整树结构并按自定义顺序递归展平，保证父子层级 100% 连续
  const tree = buildFolderTree("");
  const orderedPaths = [];

  function traverse(childrenMap) {
    const nodes = [...childrenMap.values()].sort(compareFolders);
    for (const node of nodes) {
      orderedPaths.push(node);
      if (node.children.size > 0) {
        traverse(node.children);
      }
    }
  }
  traverse(tree.children);

  // 2. 生成带缩进的选项（若有虚拟父文件夹，value 存 "path:完整路径"，保存时自动创建）
  for (const node of orderedPaths) {
    const parts = node.fullPath.split("/");
    const depth = parts.length - 1;
    const indent = depth > 0 ? "　".repeat(depth) + "└─ " : "";
    const option = document.createElement("option");

    if (node.groupId !== null) {
      option.value = String(node.groupId);
    } else {
      option.value = `path:${node.fullPath}`;
    }

    option.textContent = `${indent}${node.shortName}`;
    option.title = node.fullPath;
    select.appendChild(option);
  }

  if (selectedId !== null) {
    select.value = String(selectedId);
  }
}


// 填充“上级父文件夹”下拉框
function fillParentFolderSelect(selectedParentPath = "", excludePrefix = "") {
  const select = $("#groupParentSelect");
  if (!select) return;
  select.replaceChildren();

  const rootOpt = document.createElement("option");
  rootOpt.value = "";
  rootOpt.textContent = "📁 （作为顶级根文件夹）";
  select.appendChild(rootOpt);

  for (const fullPath of getAllFolderPaths()) {
    if (
      excludePrefix &&
      (fullPath === excludePrefix || fullPath.startsWith(`${excludePrefix}/`))
    ) {
      continue;
    }
    const parts = fullPath.split("/");
    const depth = parts.length - 1;
    const indent = "　".repeat(depth + 1) + "└─ ";
    const opt = document.createElement("option");
    opt.value = fullPath;
    opt.textContent = `${indent}${parts[parts.length - 1]}`;
    select.appendChild(opt);
  }

  select.value = selectedParentPath;
}

// 级联重命名或移动文件夹路径（供弹窗与拖拽共用）
async function moveOrRenameFolder(oldFullPath, newFullPath) {
  if (!oldFullPath || !newFullPath || oldFullPath === newFullPath) return;

  // 防止把父文件夹拖入自己的子文件夹中
  if (newFullPath.startsWith(`${oldFullPath}/`)) {
    setStatus("无法将文件夹移动到其自身的子文件夹内");
    return;
  }

  const affected = state.groups.filter((g) => {
    const p = normalizePath(g.name);
    return p === oldFullPath || p.startsWith(`${oldFullPath}/`);
  });

  if (affected.length === 0) {
    await ensureGroupByPath(newFullPath);
  } else {
    for (const g of affected) {
      const p = normalizePath(g.name);
      const updatedPath = newFullPath + p.slice(oldFullPath.length);
      await api(`/api/groups/${g.id}`, {
        method: "PUT",
        body: { name: updatedPath },
      });
    }
  }

  // 同步更新展开状态与排序权重映射
  const nextExpanded = new Set();
  for (const p of expandedGroups) {
    if (p === oldFullPath || p.startsWith(`${oldFullPath}/`)) {
      nextExpanded.add(newFullPath + p.slice(oldFullPath.length));
    } else {
      nextExpanded.add(p);
    }
  }
  expandedGroups = nextExpanded;
  saveExpandedGroups();

  const nextOrder = {};
  for (const [k, v] of Object.entries(folderOrderMap)) {
    if (k === oldFullPath || k.startsWith(`${oldFullPath}/`)) {
      nextOrder[newFullPath + k.slice(oldFullPath.length)] = v;
    } else {
      nextOrder[k] = v;
    }
  }
  folderOrderMap = nextOrder;
  saveFolderOrder();
}

// 当前拖拽载荷状态
let dragPayload = null;

function clearAllDragClasses() {
  document
    .querySelectorAll(".drag-over-inside, .drag-over-before, .drag-over-after, .dragging-item")
    .forEach((el) => {
      el.classList.remove("drag-over-inside", "drag-over-before", "drag-over-after", "dragging-item");
    });
}
// 确保某个路径对应的后端 group 存在
async function ensureGroupByPath(fullPath) {
  const clean = normalizePath(fullPath);
  let existing = state.groups.find((g) => normalizePath(g.name) === clean);
  if (existing) return existing;

  const created = await api("/api/groups", {
    method: "POST",
    body: { name: clean },
  });
  await loadGroups();
  return created;
}

// 将扁平的 state.groups 构建成多层树节点结构
function buildFolderTree(keyword = "") {
  const root = { children: new Map(), commands: [] };

  for (const group of state.groups) {
    const cleanPath = normalizePath(group.name);
    if (!cleanPath) continue;

    const matchedCommands = keyword
      ? group.commands.filter(
          (cmd) =>
            cmd.name.toLowerCase().includes(keyword) ||
            cmd.content.toLowerCase().includes(keyword)
        )
      : group.commands;

    const pathMatches = keyword && cleanPath.toLowerCase().includes(keyword);
    if (keyword && matchedCommands.length === 0 && !pathMatches) {
      continue;
    }

    const parts = cleanPath.split("/");
    let current = root;
    let accPath = "";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      accPath = accPath ? `${accPath}/${part}` : part;

      if (!current.children.has(part)) {
        current.children.set(part, {
          shortName: part,
          fullPath: accPath,
          groupId: null,
          children: new Map(),
          commands: [],
        });
      }
      current = current.children.get(part);

      if (i === parts.length - 1) {
        current.groupId = group.id;
        current.commands.push(...matchedCommands);
      }
    }
  }

  return root;
}

// 递归渲染多层文件夹与快捷命令（支持拖拽层级与同级排序）


function getOrCreateContextMenu() {
  let menu = document.getElementById("contextMenu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "contextMenu";
    menu.className = "context-menu";
    document.body.appendChild(menu);
  }
  return menu;
}

function hideContextMenu() {
  const menu = document.getElementById("contextMenu");
  if (menu) {
    menu.classList.remove("open");
    menu.style.display = "none";
  }
}

document.addEventListener("click", hideContextMenu);
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest("#sidebarTree")) {
    hideContextMenu();
  }
});

function showContextMenu(x, y, items) {
  const menu = getOrCreateContextMenu();
  menu.replaceChildren();

  menu.style.cssText = `
    position: fixed;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 175px;
    padding: 5px;
    background: #2b2d30;
    border: 1px solid #4e5157;
    border-radius: 7px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.75);
    z-index: 99999;
    left: ${x}px;
    top: ${y}px;
  `;

  for (const item of items) {
    if (item === "divider") {
      const div = document.createElement("div");
      div.style.cssText = "height: 1px; background: #393b40; margin: 3px 0;";
      menu.appendChild(div);
      continue;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = item.label;
    btn.style.cssText = `
      background: transparent;
      border: none;
      color: ${item.danger ? "#f75464" : "#bcbec4"};
      text-align: left;
      padding: 7px 10px;
      font-size: 13px;
      border-radius: 5px;
      cursor: pointer;
      width: 100%;
    `;

    btn.addEventListener("mouseenter", () => {
      btn.style.background = item.danger ? "#f75464" : "#3574f0";
      btn.style.color = "#ffffff";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.background = "transparent";
      btn.style.color = item.danger ? "#f75464" : "#bcbec4";
    });

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideContextMenu();
      item.action();
    });
    menu.appendChild(btn);
  }

  menu.classList.add("open");

  const rect = menu.getBoundingClientRect();
  const safeX = Math.max(4, Math.min(x, window.innerWidth - rect.width - 8));
  const safeY = Math.max(4, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${safeX}px`;
  menu.style.top = `${safeY}px`;
}

// 递归渲染多层文件夹与快捷命令（支持拖拽层级、同级排序、灵敏折叠与稳定右键菜单）
function renderFolderNodes(childrenMap, container, depth, keyword) {
  const sortedNodes = [...childrenMap.values()].sort(compareFolders);

  for (const node of sortedNodes) {
    const isExpanded = keyword ? true : expandedGroups.has(node.fullPath);

    const groupEl = document.createElement("div");
    groupEl.className = `tree-group ${isExpanded ? "expanded" : ""}`;

    const headerEl = document.createElement("div");
    headerEl.className = "tree-group-header";
    headerEl.style.paddingLeft = `${8 + depth * 14}px`;
    headerEl.title = `${node.fullPath}\n(单击展开/折叠，右键管理，按住拖拽可调整层级与顺序)`;

    const arrowEl = document.createElement("span");
    arrowEl.className = "tree-arrow";
    arrowEl.textContent = "▶";

    const folderIcon = document.createElement("span");
    folderIcon.textContent = isExpanded ? "📂" : "📁";

    const nameEl = document.createElement("span");
    nameEl.className = "tree-group-name";
    nameEl.textContent = node.shortName;

    const countEl = document.createElement("span");
    countEl.className = "tree-group-count";
    const totalItems = node.commands.length + node.children.size;
    countEl.textContent = String(totalItems);

    headerEl.append(arrowEl, folderIcon, nameEl, countEl);

    // 默认不开启 draggable，确保单击 100% 触发折叠/展开，不被浏览器原生拖拽吞掉
    headerEl.draggable = false;
    let downX = 0;
    let downY = 0;
    let isPointerDown = false;

    headerEl.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      isPointerDown = true;
      downX = e.clientX;
      downY = e.clientY;
    });

    headerEl.addEventListener("mousemove", (e) => {
      if (!isPointerDown || headerEl.draggable) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) >= 6) {
        headerEl.draggable = true;
      }
    });

    headerEl.addEventListener("mouseup", (e) => {
      if (e.button !== 0 || !isPointerDown) return;
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      isPointerDown = false;
      headerEl.draggable = false;

      if (moved < 6) {
        e.stopPropagation();
        if (expandedGroups.has(node.fullPath)) {
          expandedGroups.delete(node.fullPath);
        } else {
          expandedGroups.add(node.fullPath);
        }
        saveExpandedGroups();
        renderSidebarTree();
      }
    });

    headerEl.addEventListener("mouseleave", () => {
      isPointerDown = false;
    });


    // --- 文件夹拖拽源事件 ---
    headerEl.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      dragPayload = {
        type: "folder",
        fullPath: node.fullPath,
        shortName: node.shortName,
      };
      headerEl.classList.add("dragging-item");
      e.dataTransfer.effectAllowed = "move";
    });

    headerEl.addEventListener("dragend", () => {
      dragPayload = null;
      headerEl.draggable = false;
      clearAllDragClasses();
    });

    // --- 文件夹作为放置目标（支持上方插入、下方插入、中间移入子级） ---
    headerEl.addEventListener("dragover", (e) => {
      if (!dragPayload) return;
      if (dragPayload.type === "folder" && dragPayload.fullPath === node.fullPath) return;

      e.preventDefault();
      e.stopPropagation();

      const rect = headerEl.getBoundingClientRect();
      const offsetY = e.clientY - rect.top;
      const ratio = offsetY / rect.height;

      headerEl.classList.remove("drag-over-inside", "drag-over-before", "drag-over-after");

      if (dragPayload.type === "command") {
        headerEl.classList.add("drag-over-inside");
      } else {
        if (ratio < 0.25) {
          headerEl.classList.add("drag-over-before");
        } else if (ratio > 0.75) {
          headerEl.classList.add("drag-over-after");
        } else {
          headerEl.classList.add("drag-over-inside");
        }
      }
    });

    headerEl.addEventListener("dragleave", () => {
      headerEl.classList.remove("drag-over-inside", "drag-over-before", "drag-over-after");
    });

    headerEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const mode = headerEl.classList.contains("drag-over-before")
        ? "before"
        : headerEl.classList.contains("drag-over-after")
        ? "after"
        : "inside";
      clearAllDragClasses();

      const payload = dragPayload;
      dragPayload = null;
      if (!payload) return;

      try {
        if (payload.type === "command") {
          const targetGroup = await ensureGroupByPath(node.fullPath);
          if (payload.command.group_id === targetGroup.id) return;

          await api(`/api/commands/${payload.command.id}`, {
            method: "PUT",
            body: {
              group_id: targetGroup.id,
              name: payload.command.name,
              content: payload.command.content,
              auto_enter: Boolean(payload.command.auto_enter),
            },
          });
          expandedGroups.add(node.fullPath);
          saveExpandedGroups();
          await loadGroups();
          setStatus(`已移动命令“${payload.command.name}”至 ${node.shortName}`);
        } else if (payload.type === "folder") {
          if (payload.fullPath === node.fullPath) return;

          if (mode === "inside") {
            const targetPath = `${node.fullPath}/${payload.shortName}`;
            await moveOrRenameFolder(payload.fullPath, targetPath);
            expandedGroups.add(node.fullPath);
            saveExpandedGroups();
            await loadGroups();
            setStatus(`已移入子文件夹：${targetPath}`);
          } else {
            const parentParts = node.fullPath.split("/");
            parentParts.pop();
            const targetParent = parentParts.join("/");
            const movedNewPath = targetParent
              ? `${targetParent}/${payload.shortName}`
              : payload.shortName;

            if (payload.fullPath !== movedNewPath) {
              await moveOrRenameFolder(payload.fullPath, movedNewPath);
            }

            const siblings = [...childrenMap.values()]
              .sort(compareFolders)
              .map((n) => n.fullPath)
              .filter((p) => p !== movedNewPath && p !== payload.fullPath);

            const targetIdx = siblings.indexOf(node.fullPath);
            const insertIdx = mode === "before" ? targetIdx : targetIdx + 1;
            siblings.splice(Math.max(0, insertIdx), 0, movedNewPath);

            siblings.forEach((p, idx) => {
              folderOrderMap[p] = idx * 10;
            });
            saveFolderOrder();

            await loadGroups();
            setStatus(`已调整文件夹顺序：${payload.shortName}`);
          }
        }
      } catch (err) {
        reportError(err);
      }
    });

    // --- 文件夹右键菜单 ---
    headerEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        {
          label: "📁+ 新建子文件夹",
          action: () => {
            expandedGroups.add(node.fullPath);
            saveExpandedGroups();
            openGroupDialog(null, node.fullPath);
          },
        },
        {
          label: "⚡ 在此文件夹新建命令",
          action: async () => {
            try {
              expandedGroups.add(node.fullPath);
              saveExpandedGroups();
              const targetGroup = await ensureGroupByPath(node.fullPath);
              openCommandDialog({
                group_id: targetGroup.id,
                name: "",
                content: "",
                auto_enter: true,
              });
            } catch (err) {
              reportError(err);
            }
          },
        },
        "divider",
        {
          label: "✏️ 重命名 / 移动文件夹",
          action: () => openGroupDialog({ fullPath: node.fullPath }),
        },
        {
          label: "🗑️ 删除此文件夹 (含子项)",
          danger: true,
          action: async () => {
            if (!confirm(`确定删除文件夹“${node.fullPath}”及其下所有子文件夹和快捷命令？`)) {
              return;
            }
            try {
              const toDelete = state.groups.filter((g) => {
                const p = normalizePath(g.name);
                return p === node.fullPath || p.startsWith(`${node.fullPath}/`);
              });
              for (const g of toDelete) {
                await api(`/api/groups/${g.id}`, { method: "DELETE" });
              }
              for (const p of [...expandedGroups]) {
                if (p === node.fullPath || p.startsWith(`${node.fullPath}/`)) {
                  expandedGroups.delete(p);
                }
              }
              saveExpandedGroups();
              await loadGroups();
              setStatus(`已删除文件夹：${node.shortName}`);
            } catch (err) {
              reportError(err);
            }
          },
        },
      ]);
    });

    const childrenEl = document.createElement("div");
    childrenEl.className = "tree-children";

    // 1. 递归渲染子文件夹
    if (node.children.size > 0) {
      renderFolderNodes(node.children, childrenEl, depth + 1, keyword);
    }

    // 2. 渲染当前文件夹下的快捷命令
    // 2. 渲染当前文件夹下的快捷命令（支持同级拖拽排序 & 跨文件夹精确插入）
    const sortedCommands = [...node.commands].sort(compareCommands);

    for (const cmd of sortedCommands) {
      const cmdEl = document.createElement("div");
      cmdEl.className = "tree-cmd";
      cmdEl.style.paddingLeft = `${18 + depth * 14}px`;
      cmdEl.title = `${cmd.name}\n指令：${cmd.content}\n(左键发送，右键编辑/删除，拖拽可调整顺序或移动文件夹)`;
      cmdEl.draggable = true;

      cmdEl.addEventListener("dragstart", (e) => {
        e.stopPropagation();
        dragPayload = { type: "command", command: cmd, sourceFolderPath: node.fullPath };
        cmdEl.classList.add("dragging-item");
        e.dataTransfer.effectAllowed = "move";
      });

      cmdEl.addEventListener("dragend", () => {
        dragPayload = null;
        clearAllDragClasses();
      });

      // 允许将其他快捷命令拖到当前命令的上方或下方进行排序
      cmdEl.addEventListener("dragover", (e) => {
        if (!dragPayload || dragPayload.type !== "command") return;
        if (dragPayload.command.id === cmd.id) return;

        e.preventDefault();
        e.stopPropagation();

        const rect = cmdEl.getBoundingClientRect();
        const isBefore = e.clientY - rect.top < rect.height / 2;

        cmdEl.classList.remove("drag-over-before", "drag-over-after");
        cmdEl.classList.add(isBefore ? "drag-over-before" : "drag-over-after");
      });

      cmdEl.addEventListener("dragleave", () => {
        cmdEl.classList.remove("drag-over-before", "drag-over-after");
      });

      cmdEl.addEventListener("drop", async (e) => {
        if (!dragPayload || dragPayload.type !== "command") return;
        e.preventDefault();
        e.stopPropagation();

        const isBefore = cmdEl.classList.contains("drag-over-before");
        clearAllDragClasses();

        const payload = dragPayload;
        dragPayload = null;
        if (!payload || payload.command.id === cmd.id) return;

        try {
          const targetGroup = await ensureGroupByPath(node.fullPath);

          // 如果是从其他文件夹拖过来的，先更新后端所属分组
          if (payload.command.group_id !== targetGroup.id) {
            await api(`/api/commands/${payload.command.id}`, {
              method: "PUT",
              body: {
                group_id: targetGroup.id,
                name: payload.command.name,
                content: payload.command.content,
                auto_enter: Boolean(payload.command.auto_enter),
              },
            });
          }

          // 重新计算当前文件夹下所有命令的顺序权重
          const siblings = sortedCommands
            .map((c) => c.id)
            .filter((id) => id !== payload.command.id);

          const targetIdx = siblings.indexOf(cmd.id);
          const insertIdx = isBefore ? targetIdx : targetIdx + 1;
          siblings.splice(Math.max(0, insertIdx), 0, payload.command.id);

          siblings.forEach((id, idx) => {
            commandOrderMap[id] = idx * 10;
          });
          saveCommandOrder();

          expandedGroups.add(node.fullPath);
          saveExpandedGroups();
          await loadGroups();
          setStatus(`已调整命令顺序：${payload.command.name}`);
        } catch (err) {
          reportError(err);
        }
      });

      const infoEl = document.createElement("div");
      infoEl.className = "tree-cmd-info";

      const titleEl = document.createElement("div");
      titleEl.className = "tree-cmd-name";
      titleEl.textContent = `${cmd.auto_enter ? "⚡" : "📝"} ${cmd.name}`;

      const previewEl = document.createElement("div");
      previewEl.className = "tree-cmd-preview";
      previewEl.textContent = commandPreview(cmd.content);

      infoEl.append(titleEl, previewEl);
      cmdEl.appendChild(infoEl);

      cmdEl.addEventListener("click", (e) => {
        e.stopPropagation();
        sendCommand(cmd.content, cmd.auto_enter);
      });

      cmdEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [
          { label: "🚀 立即发送并执行", action: () => sendCommand(cmd.content, true) },
          { label: "📋 仅填充到终端 (不回车)", action: () => sendCommand(cmd.content, false) },
          "divider",
          { label: "✏️ 编辑快捷命令", action: () => openCommandDialog(cmd) },
          {
            label: "🗑️ 删除命令",
            danger: true,
            action: async () => {
              if (!confirm(`确定删除快捷命令“${cmd.name}”？`)) return;
              try {
                await api(`/api/commands/${cmd.id}`, { method: "DELETE" });
                delete commandOrderMap[cmd.id];
                saveCommandOrder();
                await loadGroups();
              } catch (err) {
                reportError(err);
              }
            },
          },
        ]);
      });

      childrenEl.appendChild(cmdEl);
    }


    groupEl.append(headerEl, childrenEl);
    container.appendChild(groupEl);
  }
}



const SIDEBAR_DEFAULT_FONT_SIZE = 13;
const SIDEBAR_MIN_FONT_SIZE = 11;
const SIDEBAR_MAX_FONT_SIZE = 24;

let sidebarFontSize = (() => {
  const saved = Number(localStorage.getItem("web-terminal-sidebar-font-size"));
  return Number.isFinite(saved) && saved >= SIDEBAR_MIN_FONT_SIZE && saved <= SIDEBAR_MAX_FONT_SIZE
    ? saved
    : SIDEBAR_DEFAULT_FONT_SIZE;
})();

let sidebarSaveTimer = null;
let sidebarWheelRaf = null;
let pendingSidebarDelta = 0;

function applySidebarFontSize(nextSize) {
  const clamped = Math.max(SIDEBAR_MIN_FONT_SIZE, Math.min(SIDEBAR_MAX_FONT_SIZE, Math.round(nextSize)));
  sidebarFontSize = clamped;

  if (sidebarTree) {
    sidebarTree.style.fontFamily = TERMINAL_FONT_FAMILY;
    sidebarTree.style.setProperty("--sidebar-font-size", `${clamped}px`);
  }
  if (sidebarSearchInput) {
    sidebarSearchInput.style.fontFamily = TERMINAL_FONT_FAMILY;
    sidebarSearchInput.style.fontSize = `${clamped}px`;
  }

  clearTimeout(sidebarSaveTimer);
  sidebarSaveTimer = setTimeout(() => {
    localStorage.setItem("web-terminal-sidebar-font-size", String(clamped));
  }, 250);
} // <--- 注意：函数在这里就已经结束了！

// 下面是独立的一次性事件绑定（绝对不能放进上面的函数里面）
if ($("#sidebarFontDecreaseBtn")) {
  $("#sidebarFontDecreaseBtn").addEventListener("click", () => {
    applySidebarFontSize(sidebarFontSize - 1);
    setStatus(`侧边栏字号：${sidebarFontSize}px`);
  });
}

if ($("#sidebarFontIncreaseBtn")) {
  $("#sidebarFontIncreaseBtn").addEventListener("click", () => {
    applySidebarFontSize(sidebarFontSize + 1);
    setStatus(`侧边栏字号：${sidebarFontSize}px`);
  });
}

if (sidebarTree) {
  sidebarTree.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();

      pendingSidebarDelta += event.deltaY < 0 ? 1 : -1;

      if (!sidebarWheelRaf) {
        sidebarWheelRaf = requestAnimationFrame(() => {
          const step = pendingSidebarDelta > 0 ? 1 : -1;
          pendingSidebarDelta = 0;
          sidebarWheelRaf = null;

          applySidebarFontSize(sidebarFontSize + step);
          setStatus(`侧边栏字号：${sidebarFontSize}px`);
        });
      }
    },
    { passive: false }
  );
}


function renderSidebarTree() {
  if (!sidebarTree) return;
  sidebarTree.replaceChildren();
  const keyword = sidebarSearchInput ? sidebarSearchInput.value.trim().toLowerCase() : "";

  // 首次加载时：仅展开顶级（一级）文件夹，二级及以下子文件夹全部默认折叠
  if (isFirstGroupLoad && state.groups.length > 0) {
    getAllFolderPaths().forEach((p) => {
      if (!p.includes("/")) {
        expandedGroups.add(p);
      }
    });
    isFirstGroupLoad = false;
    saveExpandedGroups();
  }

  const tree = buildFolderTree(keyword);
  renderFolderNodes(tree.children, sidebarTree, 0, keyword);
  applySidebarFontSize(sidebarFontSize);
}


// 侧边栏空白区域支持接收子文件夹拖出，提升为顶级根文件夹
if (sidebarTree) {
  sidebarTree.addEventListener("dragover", (e) => {
    if (dragPayload && dragPayload.type === "folder" && dragPayload.fullPath.includes("/")) {
      e.preventDefault();
    }
  });

  sidebarTree.addEventListener("drop", async (e) => {
    if (
      dragPayload &&
      dragPayload.type === "folder" &&
      dragPayload.fullPath.includes("/") &&
      e.target === sidebarTree
    ) {
      e.preventDefault();
      clearAllDragClasses();
      try {
        await moveOrRenameFolder(dragPayload.fullPath, dragPayload.shortName);
        expandedGroups.add(dragPayload.shortName);
        saveExpandedGroups();
        await loadGroups();
        setStatus(`已将“${dragPayload.shortName}”提升为顶级文件夹`);
      } catch (err) {
        reportError(err);
      }
    }
  });
}
			


function renderGroupBar() {}
function renderManager() {}

async function loadGroups() {
  state.groups = await api("/api/groups");
  renderSidebarTree();

  const editorGroup = $("#editorGroup");
  if (editorGroup) {
    fillGroupSelect(editorGroup, editorGroup.value || null);
  }
}

// 自定义文件夹弹窗（支持新建顶级/子文件夹、重命名、跨目录移动）
function openGroupDialog(target = null, defaultParentPath = "") {
  const isEdit = Boolean(target && target.fullPath);
  state.editingGroupPath = isEdit ? target.fullPath : null;

  $("#groupDialogTitle").textContent = isEdit
    ? "重命名 / 移动文件夹"
    : defaultParentPath
    ? "新建子文件夹"
    : "新建文件夹";

  if (isEdit) {
    const parts = target.fullPath.split("/");
    const shortName = parts.pop();
    const parentPath = parts.join("/");
    fillParentFolderSelect(parentPath, target.fullPath);
    $("#groupNameInput").value = shortName;
  } else {
    fillParentFolderSelect(defaultParentPath, "");
    $("#groupNameInput").value = "";
  }

  showDialog($("#groupDialog"));
  $("#groupNameInput").focus();
  $("#groupNameInput").select();
}

async function submitGroupDialog() {
  try {
    const rawName = $("#groupNameInput").value.trim().replace(/\//g, "-");
    if (!rawName) {
      throw new Error("请输入文件夹名称");
    }

    const parentPath = $("#groupParentSelect") ? $("#groupParentSelect").value : "";
    const newFullPath = parentPath ? `${parentPath}/${rawName}` : rawName;
    const oldFullPath = state.editingGroupPath;

    if (!oldFullPath) {
      await ensureGroupByPath(newFullPath);
      if (parentPath) expandedGroups.add(parentPath);
      expandedGroups.add(newFullPath);
      saveExpandedGroups();
      await loadGroups();
      closeDialog("groupDialog");
      setStatus(`已创建文件夹：${newFullPath}`);
    } else if (oldFullPath !== newFullPath) {
      const affected = state.groups.filter((g) => {
        const p = normalizePath(g.name);
        return p === oldFullPath || p.startsWith(`${oldFullPath}/`);
      });

      if (affected.length === 0) {
        await ensureGroupByPath(newFullPath);
      } else {
        for (const g of affected) {
          const p = normalizePath(g.name);
          const updatedPath = newFullPath + p.slice(oldFullPath.length);
          await api(`/api/groups/${g.id}`, {
            method: "PUT",
            body: { name: updatedPath },
          });
        }
      }

      const nextExpanded = new Set();
      for (const p of expandedGroups) {
        if (p === oldFullPath || p.startsWith(`${oldFullPath}/`)) {
          nextExpanded.add(newFullPath + p.slice(oldFullPath.length));
        } else {
          nextExpanded.add(p);
        }
      }
      if (parentPath) nextExpanded.add(parentPath);
      expandedGroups = nextExpanded;
      saveExpandedGroups();

      await loadGroups();
      closeDialog("groupDialog");
      setStatus(`文件夹已更新为：${newFullPath}`);
    } else {
      closeDialog("groupDialog");
    }
  } catch (error) {
    reportError(error);
  }
}

if ($("#saveGroupButton")) {
  $("#saveGroupButton").addEventListener("click", submitGroupDialog);
}

if ($("#groupNameInput")) {
  $("#groupNameInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitGroupDialog();
    }
  });
}

if ($("#toggleSidebarBtn") && xshellSidebar) {
  $("#toggleSidebarBtn").addEventListener("click", () => {
    const collapsed = xshellSidebar.classList.toggle("collapsed");
    $("#toggleSidebarBtn").classList.toggle("active", !collapsed);
    setTimeout(fitVisible, 160);
  });
}

if ($("#sidebarResizer") && xshellSidebar) {
  const resizer = $("#sidebarResizer");
  let dragging = false;
  resizer.addEventListener("mousedown", (e) => {
    dragging = true;
    resizer.classList.add("dragging");
    document.body.style.cursor = "col-resize";
    e.preventDefault();
  });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    xshellSidebar.style.width = `${Math.max(180, Math.min(480, e.clientX))}px`;
    scheduleFit();
  });
  document.addEventListener("mouseup", () => {
    if (dragging) {
      dragging = false;
      resizer.classList.remove("dragging");
      document.body.style.cursor = "";
      fitVisible();
    }
  });
}

if ($("#sidebarAddGroupBtn")) {
  $("#sidebarAddGroupBtn").addEventListener("click", () => openGroupDialog());
}

if ($("#sidebarAddCmdBtn")) {
  $("#sidebarAddCmdBtn").addEventListener("click", () => openCommandDialog());
}

if ($("#sidebarCollapseAllBtn")) {
  $("#sidebarCollapseAllBtn").addEventListener("click", () => {
    if (expandedGroups.size > 0) {
      expandedGroups.clear();
    } else {
      getAllFolderPaths().forEach((p) => expandedGroups.add(p));
    }
    saveExpandedGroups();
    renderSidebarTree();
  });
}

if (sidebarSearchInput) {
  sidebarSearchInput.addEventListener("input", renderSidebarTree);
}

// ----------------------------
// 8. 多行编辑器与命令弹窗
// ----------------------------

const EDITOR_DEFAULT_FONT_SIZE = 15;
const EDITOR_MIN_FONT_SIZE = 11;
const EDITOR_MAX_FONT_SIZE = 30;

let editorFontSize = (() => {
  const saved = Number(localStorage.getItem("web-terminal-editor-font-size"));
  return Number.isFinite(saved) && saved >= EDITOR_MIN_FONT_SIZE && saved <= EDITOR_MAX_FONT_SIZE
    ? saved
    : EDITOR_DEFAULT_FONT_SIZE;
})();

// 第 1344 行附近：修改 applyEditorFontSize
function applyEditorFontSize(nextSize) {
  const clamped = Math.max(EDITOR_MIN_FONT_SIZE, Math.min(EDITOR_MAX_FONT_SIZE, Math.round(nextSize)));
  editorFontSize = clamped;
  localStorage.setItem("web-terminal-editor-font-size", String(clamped));

  const resetBtn = $("#editorFontResetBtn");
  if (resetBtn) {
    resetBtn.textContent = `${clamped}px`;
  }

  const sharedFont = "'Cascadia Code', Consolas, 'Microsoft YaHei', monospace";
  const targets = [$("#lineNumbers"), $("#editorHighlightLayer"), $("#editorText")];
  for (const el of targets) {
    if (!el) continue;
    el.style.setProperty("font-family", sharedFont, "important");
    el.style.setProperty("font-size", `${clamped}px`, "important");
    el.style.setProperty("line-height", "1.5", "important");
  }
  updateLineNumbers();
}



function updateLineNumbers() {
  const editorText = $("#editorText");
  const lineNumbers = $("#lineNumbers");
  if (!editorText) return;

  const text = editorText.value;
  if (lineNumbers) {
    const count = Math.max(1, text.split("\n").length);
    lineNumbers.textContent = Array.from({ length: count }, (_, i) => String(i + 1)).join("\n");
    lineNumbers.scrollTop = editorText.scrollTop;
  }

  const highlightLayer = ensureHighlightLayer(editorText, "editorHighlightLayer");
  if (highlightLayer) {
    highlightLayer.innerHTML = renderCommandCodeHighlight(text);
    highlightLayer.scrollTop = editorText.scrollTop;
    highlightLayer.scrollLeft = editorText.scrollLeft;
  }
}

function openEditor() {
  const editorGroup = $("#editorGroup");
  if (editorGroup) {
    fillGroupSelect(editorGroup, editorGroup.value || null);
  }

  // 每次新打开多行编辑器时清空上次残留内容，保持空白编辑区
  const editorText = $("#editorText");
  if (editorText) {
    editorText.value = "";
    editorText.scrollTop = 0;
    editorText.scrollLeft = 0;
  }

  showDialog($("#editorDialog"));
  applyEditorFontSize(editorFontSize);
  updateLineNumbers();

  if (editorText) {
    editorText.focus();
  }
}



if ($("#editorFontDecreaseBtn")) {
  $("#editorFontDecreaseBtn").addEventListener("click", () => {
    applyEditorFontSize(editorFontSize - 1);
    $("#editorText")?.focus();
  });
}

if ($("#editorFontIncreaseBtn")) {
  $("#editorFontIncreaseBtn").addEventListener("click", () => {
    applyEditorFontSize(editorFontSize + 1);
    $("#editorText")?.focus();
  });
}

if ($("#editorFontResetBtn")) {
  $("#editorFontResetBtn").addEventListener("click", () => {
    applyEditorFontSize(EDITOR_DEFAULT_FONT_SIZE);
    $("#editorText")?.focus();
  });
}

if ($("#editorDialog")) {
  $("#editorDialog").addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();

      if (event.deltaY < 0) {
        applyEditorFontSize(editorFontSize + 1);
      } else if (event.deltaY > 0) {
        applyEditorFontSize(editorFontSize - 1);
      }
    },
    { passive: false }
  );
}


if ($("#editorButton")) {
  $("#editorButton").addEventListener("click", openEditor);
}

if ($("#editorText")) {
  $("#editorText").addEventListener("input", updateLineNumbers);

  $("#editorText").addEventListener("scroll", () => {
    const textarea = $("#editorText");
    if ($("#lineNumbers")) {
      $("#lineNumbers").scrollTop = textarea.scrollTop;
    }
    const layer = document.getElementById("editorHighlightLayer");
    if (layer) {
      layer.scrollTop = textarea.scrollTop;
      layer.scrollLeft = textarea.scrollLeft;
    }
  });

  $("#editorText").addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const textarea = event.target;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.value = textarea.value.slice(0, start) + "    " + textarea.value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + 4;
      updateLineNumbers();
    }
  });
}


if ($("#sendEditorButton")) {
  $("#sendEditorButton").addEventListener("click", () => {
    const content = $("#editorText").value;
    if (!content.trim()) return;
    closeDialog("editorDialog");
    sendCommand(content, true);
  });
}

if ($("#saveEditorCommandButton")) {
  $("#saveEditorCommandButton").addEventListener("click", async () => {
    try {
      const content = $("#editorText").value;
      if (!content.trim()) {
        alert("命令内容不能为空");
        return;
      }
      if (!state.groups.length) {
        alert("请先创建分组");
        return;
      }

      const rawVal = $("#editorGroup").value;
      let groupId = null;
      if (rawVal && rawVal.startsWith("path:")) {
        const targetGroup = await ensureGroupByPath(rawVal.slice(5));
        groupId = targetGroup.id;
      } else {
        groupId = Number(rawVal) || state.groups[0].id;
      }

      openCommandDialog({
        group_id: groupId,
        name: "",
        content,
        auto_enter: true,
      });
    } catch (error) {
      reportError(error);
    }
  });
}


function escapeHtmlForEditor(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
// 严禁在叠加层使用 font-weight: bold/700，否则部分等宽字体加粗后宽度变大，导致光标向右错位
const HL_INLINE_STYLES = {
  comment: "color:#7a7e85;font-style:italic;",
  url: "color:#56a8f5;text-decoration:underline;",
  path: "color:#2aacb8;",
  str: "color:#6aab73;",
  err: "color:#f75464;",
  warn: "color:#e5c07b;",
  ok: "color:#85c46c;",
  kw: "color:#c77dbb;",
  flag: "color:#70aeff;",
  num: "color:#42c3d4;",
};


function renderCommandCodeHighlight(rawText) {
  if (!rawText) return "";

  const EDITOR_HIGHLIGHT_REGEX = new RegExp(
    [
      "(?<comment>(?:^|\\n)\\s*(?:#|::|REM\\b)[^\\r\\n]*)",
      "(?<url>https?:\\/\\/[^\\s\"'<>\\x00-\\x1f]+)",
      "(?<ip>\\b(?:\\d{1,3}\\.){3}\\d{1,3}(?::\\d{1,5})?\\b)",
      "(?<path>(?:[a-zA-Z]:\\\\|\\.{1,2}\\\\)[^\\s\"'<>|:*?\\x00-\\x1f]+|\\b[\\w.-]+\\.(?:py|js|html|css|json|sql|db|txt|log|md|sh|bat|ps1|exe|yml|yaml|toml|ini)\\b)",
      "(?<str>\"[^\"\\r\\n\\x00-\\x1f]*\"|'[^'\\r\\n\\x00-\\x1f]*')",
      "(?<err>\\b(?:ERROR|FATAL|CRITICAL|EXCEPTION|FAILED|FAILURE|DENIED|REFUSED|TIMEOUT|UNREACHABLE|Traceback|Error|False|None|null|404|500|502|503)\\b)",
      "(?<warn>\\b(?:WARN|WARNING|DEPRECATED|CAUTION|RETRY|SKIPPED|INVALID|Warning|301|302|304)\\b)",
      "(?<ok>\\b(?:SUCCESS|SUCCEEDED|OK|PASSED|CONNECTED|ACTIVE|RUNNING|READY|DONE|True|200|201)\\b)",
      "(?<kw>\\b(?:python|pythonw|pip|git|npm|npx|node|uvicorn|fastapi|docker|kubectl|cd|dir|ls|mkdir|rmdir|del|copy|xcopy|move|type|echo|cls|ping|ipconfig|netstat|tracert|nslookup|curl|tasklist|taskkill|systeminfo|where|findstr|set|help|INFO|DEBUG|NOTICE|STARTING|LISTENING|GET|POST|PUT|DELETE)\\b)",
      "(?<flag>(?<=\\s|^)--?[a-zA-Z0-9_-]+)",
      "(?<num>\\b\\d+(?:\\.\\d+)*(?:ms|s|KB|MB|GB|B|%)?\\b)",
    ].join("|"),
    "g"
  );

  let result = "";
  let lastIndex = 0;

  for (const match of rawText.matchAll(EDITOR_HIGHLIGHT_REGEX)) {
    const start = match.index;
    const token = match[0];
    const groups = match.groups || {};

    if (start > lastIndex) {
      result += escapeHtmlForEditor(rawText.slice(lastIndex, start));
    }

    let style = "";
    if (groups.comment) style = HL_INLINE_STYLES.comment;
    else if (groups.url || groups.ip) style = HL_INLINE_STYLES.url;
    else if (groups.path) style = HL_INLINE_STYLES.path;
    else if (groups.str) style = HL_INLINE_STYLES.str;
    else if (groups.err) style = HL_INLINE_STYLES.err;
    else if (groups.warn) style = HL_INLINE_STYLES.warn;
    else if (groups.ok) style = HL_INLINE_STYLES.ok;
    else if (groups.kw) style = HL_INLINE_STYLES.kw;
    else if (groups.flag) style = HL_INLINE_STYLES.flag;
    else if (groups.num) style = HL_INLINE_STYLES.num;

    const safeToken = escapeHtmlForEditor(token);
    result += style ? `<span style="${style}">${safeToken}</span>` : safeToken;
    lastIndex = start + token.length;
  }

  if (lastIndex < rawText.length) {
    result += escapeHtmlForEditor(rawText.slice(lastIndex));
  }

  if (rawText.endsWith("\n")) {
    result += "\u200b";
  }

  return result;
}

function ensureHighlightLayer(textarea, layerId) {
  if (!textarea) return null;

  let stage = textarea.parentElement;
  if (!stage || (!stage.classList.contains("editor-code-stage") && !stage.classList.contains("cmd-code-stage"))) {
    const newStage = document.createElement("div");
    newStage.className = "editor-code-stage";
    newStage.style.cssText = `
      position: relative;
      flex: 1;
      min-width: 0;
      height: 100%;
      overflow: hidden;
    `;
    textarea.parentNode.insertBefore(newStage, textarea);
    newStage.appendChild(textarea);
    stage = newStage;
  } else {
    stage.style.position = "relative";
    stage.style.flex = "1";
    stage.style.minWidth = "0";
    stage.style.height = "100%";
    stage.style.overflow = "hidden";
  }

  let layer = document.getElementById(layerId);
  if (!layer) {
    layer = document.createElement("pre");
    layer.id = layerId;
    layer.setAttribute("aria-hidden", "true");
    stage.insertBefore(layer, textarea);
  } else if (layer.parentElement !== stage) {
    stage.insertBefore(layer, textarea);
  }

  const cs = getComputedStyle(textarea);
  const sharedFont = "'Cascadia Code', Consolas, 'Microsoft YaHei', monospace";

  // 顶层与底层都使用 overflow: scroll，保证底部横向滚动条占位高度完全相同，滑到底部绝不错行
  textarea.style.setProperty("position", "absolute", "important");
  textarea.style.setProperty("inset", "0", "important");
  textarea.style.setProperty("margin", "0", "important");
  textarea.style.setProperty("padding", "10px 12px", "important");
  textarea.style.setProperty("border", "none", "important");
  textarea.style.setProperty("width", "100%", "important");
  textarea.style.setProperty("height", "100%", "important");
  textarea.style.setProperty("box-sizing", "border-box", "important");
  textarea.style.setProperty("font-family", sharedFont, "important");
  textarea.style.setProperty("font-size", cs.fontSize, "important");
  textarea.style.setProperty("font-weight", "400", "important");
  textarea.style.setProperty("line-height", "1.5", "important");
  textarea.style.setProperty("letter-spacing", "0px", "important");
  textarea.style.setProperty("word-spacing", "0px", "important");
  textarea.style.setProperty("font-variant-ligatures", "none", "important");
  textarea.style.setProperty("tab-size", "4", "important");
  textarea.style.setProperty("white-space", "pre", "important");
  textarea.style.setProperty("overflow", "scroll", "important");
  textarea.style.setProperty("background", "transparent", "important");
  textarea.style.setProperty("background-color", "transparent", "important");
  textarea.style.setProperty("z-index", "2", "important");
  textarea.style.setProperty("caret-color", "#ffffff", "important");
  textarea.style.setProperty("color", "transparent", "important");
  textarea.style.setProperty("-webkit-text-fill-color", "transparent", "important");

  layer.style.cssText = `
    position: absolute !important;
    inset: 0 !important;
    margin: 0 !important;
    padding: 10px 12px !important;
    border: none !important;
    width: 100% !important;
    height: 100% !important;
    box-sizing: border-box !important;
    font-family: ${sharedFont} !important;
    font-size: ${cs.fontSize} !important;
    font-weight: 400 !important;
    line-height: 1.5 !important;
    letter-spacing: 0px !important;
    word-spacing: 0px !important;
    font-variant-ligatures: none !important;
    tab-size: 4 !important;
    white-space: pre !important;
    overflow: scroll !important;
    scrollbar-color: transparent transparent !important;
    pointer-events: none !important;
    color: #bcbec4 !important;
    background: transparent !important;
    z-index: 1 !important;
    display: block !important;
    visibility: visible !important;
    opacity: 1 !important;
  `;


  return layer;
}


function updateCommandEditorView() {
  const textarea = $("#commandContent");
  const lineNumbers = $("#commandLineNumbers");
  if (!textarea) return;

  const text = textarea.value;
  if (lineNumbers) {
    const count = Math.max(1, text.split("\n").length);
    lineNumbers.textContent = Array.from({ length: count }, (_, i) => String(i + 1)).join("\n");
    lineNumbers.scrollTop = textarea.scrollTop;
  }

  const highlightLayer = ensureHighlightLayer(textarea, "commandHighlightLayer");
  if (highlightLayer) {
    highlightLayer.innerHTML = renderCommandCodeHighlight(text);
    highlightLayer.scrollTop = textarea.scrollTop;
    highlightLayer.scrollLeft = textarea.scrollLeft;
  }
}

if ($("#commandContent")) {
  $("#commandContent").addEventListener("input", updateCommandEditorView);

  $("#commandContent").addEventListener("scroll", () => {
    const textarea = $("#commandContent");
    if ($("#commandLineNumbers")) {
      $("#commandLineNumbers").scrollTop = textarea.scrollTop;
    }
    if ($("#commandHighlightLayer")) {
      $("#commandHighlightLayer").scrollTop = textarea.scrollTop;
      $("#commandHighlightLayer").scrollLeft = textarea.scrollLeft;
    }
  });

  // 支持在命令编辑框内按 Tab 插入 4 个空格，而不是跳出输入框焦点
  $("#commandContent").addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const textarea = event.target;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.value = textarea.value.slice(0, start) + "    " + textarea.value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + 4;
      updateCommandEditorView();
    }
  });
}


function openCommandDialog(command = null) {
  if (!state.groups.length) {
    alert("请先创建分组");
    return;
  }

  state.editingCommandId = command && command.id ? command.id : null;
  $("#commandDialogTitle").textContent = state.editingCommandId ? "编辑快捷命令" : "新建快捷命令";
  fillGroupSelect($("#commandGroup"), command ? command.group_id : state.groups[0].id);

  $("#commandName").value = command ? command.name : "";
  $("#commandContent").value = command ? command.content : "";
  $("#commandAutoEnter").checked = command ? Boolean(command.auto_enter) : true;

  showDialog($("#commandDialog"));
  updateCommandEditorView();
  $("#commandName").focus();
}


if ($("#manageButton")) {
  $("#manageButton").addEventListener("click", () => {
    renderManager();
    showDialog($("#managerDialog"));
  });
}

if ($("#addGroupButton")) {
  $("#addGroupButton").addEventListener("click", async () => {
    const name = prompt("新分组名称");
    if (name === null) return;
    try {
      await api("/api/groups", { method: "POST", body: { name } });
      await loadGroups();
    } catch (error) {
      reportError(error);
    }
  });
}

if ($("#addCommandButton")) {
  $("#addCommandButton").addEventListener("click", () => openCommandDialog());
}

if ($("#saveCommandButton")) {
  $("#saveCommandButton").addEventListener("click", async () => {
    try {
      const rawVal = $("#commandGroup").value;
      let groupId = null;

      if (rawVal && rawVal.startsWith("path:")) {
        const targetGroup = await ensureGroupByPath(rawVal.slice(5));
        groupId = targetGroup.id;
      } else {
        groupId = Number(rawVal) || (state.groups[0] && state.groups[0].id);
      }

      const name = $("#commandName").value.trim();
      const content = $("#commandContent").value;

      if (!groupId) {
        throw new Error("请先创建一个分组后再添加命令");
      }
      if (!name) {
        throw new Error("请填写快捷命令名称");
      }
      if (!content.trim()) {
        throw new Error("请填写命令内容");
      }

      const body = {
        group_id: groupId,
        name,
        content,
        auto_enter: $("#commandAutoEnter").checked,
      };
      const id = state.editingCommandId;
      await api(id ? `/api/commands/${id}` : "/api/commands", {
        method: id ? "PUT" : "POST",
        body,
      });
      await loadGroups();
      closeDialog("commandDialog");
      setStatus("快捷命令已保存");
    } catch (error) {
      reportError(error);
    }
  });
}



// ----------------------------
// 9. 历史模糊搜索 (Ctrl+R)
// ----------------------------

function fuzzyMatch(text, query) {
  const source = text.toLowerCase();
  const target = query.toLowerCase();
  let position = 0;

  for (const character of source) {
    if (character === target[position]) {
      position += 1;
    }
    if (position === target.length) {
      return true;
    }
  }
  return target.length === 0;
}

function renderHistory() {
  const query = $("#historyQuery").value.trim();
  const results = $("#historyResults");
  results.replaceChildren();

  const matches = state.history.filter((item) => fuzzyMatch(item, query)).slice(0, 50);

  if (!matches.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "没有匹配的历史命令";
    results.appendChild(empty);
    return;
  }

  for (const command of matches) {
    const button = document.createElement("button");
    button.className = "history-result";
    button.textContent = command;

    button.addEventListener("click", () => {
      const pane = activePane();
      closeDialog("historyDialog");
      if (!pane || !pane.tracking) return;

      const backspaces = "\b".repeat([...pane.input].length);
      sendInput(pane, backspaces + command);
      pane.input = command;
      pane.ghostText = "";
      pane.ghost.textContent = "";
      pane.term.focus();
    });

    results.appendChild(button);
  }
}

function openHistory() {
  $("#historyQuery").value = "";

  renderHistory();
  showDialog($("#historyDialog"));
  $("#historyQuery").focus();
}

if ($("#historyQuery")) {
  $("#historyQuery").addEventListener("input", renderHistory);
}

// ----------------------------
// 10. 全局快捷键与启动
// ----------------------------

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "e") {
    event.preventDefault();
    if (!$("#editorDialog").open) {
      openEditor();
    }
    return;
  }

  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "z") {
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    toggleFocus();
    return;
  }

  if (event.key === "Escape" && state.focused !== null && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    state.focused = null;
    layoutPanes();
  }
});

async function start() {
  if (
    typeof Terminal === "undefined" ||
    typeof FitAddon === "undefined" ||
    typeof WebLinksAddon === "undefined"
  ) {
    setStatus("缺少本地终端库，请运行 python backend/main.py --vendor");
    return;
  }

  for (let index = 0; index < 4; index += 1) {
    state.panes.push(createPane(index));
  }

  layoutPanes();

  try {
    await Promise.all([loadSettings(), loadGroups()]);
  } catch (error) {
    reportError(error);
  }
}
// ----------------------------
// 11. Windows CMD 常用命令速查手册 (Help)
// ----------------------------

// ----------------------------
// 11. 全栈命令行速查手册 (CMD / Linux / Python / MySQL)
// ----------------------------

const HELP_DOCS = {
  cmd: {
    label: "Windows CMD",
    docTitle: "🌐 微软 CMD 官方文档 ↗",
    docUrl: "https://microsoft.com",
    groups: [
      {
        category: "📁 目录与文件操作",
        items: [
          { cmd: "dir", desc: "列出目录文件与子文件夹（/a 显示隐藏，/s 递归，/o:d 按时间排序）", example: "dir /a /o:d" },
          { cmd: "cd", desc: "切换当前工作目录（跨盘符切换必须加 /d 参数）", example: "cd /d D:\\Projects" },
          { cmd: "mkdir / md", desc: "创建新目录（自动递归创建多级不存在的父目录）", example: "mkdir logs\\2026\\app" },
          { cmd: "xcopy / robocopy", desc: "高效复制整个目录树（/E 含空目录，/I 自动建目录，/Y 静默覆盖）", example: "xcopy src backup /E /I /Y" },
          { cmd: "del / rmdir", desc: "删除文件（/f 强制，/q 安静）或删除非空文件夹（rmdir /s /q）", example: "rmdir /s /q build" },
          { cmd: "type / more", desc: "在终端输出纯文本文件内容（more 支持按空格逐页查看）", example: "type .env" },
          { cmd: "where", desc: "查找命令或可执行文件在系统环境变量 PATH 中的完整路径", example: "where python" },
          { cmd: "mklink", desc: "创建符号链接或目录联接（/D 目录符号链接，/J 目录联接）", example: "mklink /J link_dir D:\\target_dir" },
        ],
      },
      {
        category: "🌐 网络诊断与端口排查",
        items: [
          { cmd: "netstat", desc: "排查端口占用与网络连接（-a 所有连接，-n 数字IP，-o 显示进程PID）", example: "netstat -ano | findstr :8080" },
          { cmd: "ipconfig", desc: "查看网卡 IP、子网掩码、网关及 DNS（/flushdns 刷新 DNS 缓存）", example: "ipconfig /all" },
          { cmd: "ping", desc: "测试网络连通性与丢包延迟（-t 持续测试，-n 指定发包次数）", example: "ping 127.0.0.1 -n 4" },
          { cmd: "tracert", desc: "追踪数据包到达目标主机经过的每一跳路由与耗时", example: "tracert -d 8.8.8.8" },
          { cmd: "nslookup", desc: "查询域名的 DNS 解析记录（可指定 DNS 服务器如 223.5.5.5）", example: "nslookup github.com 223.5.5.5" },
          { cmd: "curl", desc: "测试 HTTP/HTTPS 接口响应头（-I 仅看响应头，-v 显示握手详情）", example: "curl -I http://127.0.0.1:8080" },
        ],
      },
      {
        category: "⚙️ 进程、服务与系统管理",
        items: [
          { cmd: "tasklist", desc: "列出当前运行的所有进程、PID 与内存占用（/svc 显示关联服务）", example: "tasklist | findstr python" },
          { cmd: "taskkill", desc: "强制终止进程（/F 强制结束，/T 连同子进程一并结束，/IM 按镜像名）", example: "taskkill /F /T /IM python.exe" },
          { cmd: "systeminfo", desc: "查看系统版本、启动时间、物理内存、CPU 及已安装补丁", example: "systeminfo | findstr /B /C:\"OS\"" },
          { cmd: "set / setx", desc: "查看/设置当前会话临时环境变量（setx 永久写入用户环境变量）", example: "set PATH" },
          { cmd: "sc / net", desc: "管理系统后台服务状态（net start 查看运行中服务，sc query 查询服务）", example: "net start" },
          { cmd: "shutdown", desc: "定时关机或重启（/r 重启，/s 关机，/t 秒数，/a 取消计划）", example: "shutdown /r /t 60" },
        ],
      },
      {
        category: "🔎 文本检索与管道组合",
        items: [
          { cmd: "findstr", desc: "在输出流或文件中搜索关键字（/i 忽略大小写，/n 显示行号，/s 递归目录）", example: "findstr /i /n \"error\" app.log" },
          { cmd: "&& / || / |", desc: "管道传递输出（|）；前成功才执行后（&&）；前失败才执行后（||）", example: "python --version && pip list" },
        ],
      },
    ],
  },

  linux: {
    label: "Linux Shell",
    docTitle: "🌐 GNU Bash / Linux 手册 ↗",
    docUrl: "https://gnu.org",
    groups: [
      {
        category: "📁 文件、目录与权限管理",
        items: [
          { cmd: "ls", desc: "列出目录内容（-l 详细信息，-a 含隐藏文件，-h 人类可读文件大小）", example: "ls -lah" },
          { cmd: "cd / pwd", desc: "切换目录（cd - 返回上一次所在目录，cd ~ 回主目录，pwd 显示当前路径）", example: "cd - && pwd" },
          { cmd: "cp / mv / rm", desc: "复制（cp -r 递归目录）、移动/重命名（mv）、删除（rm -rf 强制递归删除）", example: "cp -rp config.yml config.yml.bak" },
          { cmd: "find", desc: "按文件名、大小、修改时间精准查找文件（-name 按名，-mtime -1 近24小时）", example: "find /var/log -name \"*.log\" -mtime -1" },
          { cmd: "chmod / chown", desc: "修改文件权限（755 可执行，644 只读）与所属用户/用户组（-R 递归）", example: "chmod +x deploy.sh && chown -R www:www /app" },
          { cmd: "tar", desc: "打包与解压（-czvf 压缩为 .tar.gz，-xzvf 解压，-C 指定解压目标目录）", example: "tar -czvf backup.tar.gz ./project" },
          { cmd: "ln -s", desc: "创建软链接（符号链接，类似 Windows 快捷方式，常用于切换版本）", example: "ln -sfn /opt/python3.11/bin/python3 /usr/local/bin/python" },
        ],
      },
      {
        category: "📄 文本查看、过滤与三剑客",
        items: [
          { cmd: "tail / head", desc: "查看文件末尾/开头内容（tail -f 实时滚动跟踪最新日志，-n 指定行数）", example: "tail -f -n 100 app.log" },
          { cmd: "grep", desc: "正则文本搜索（-i 忽略大小写，-r 递归目录，-n 行号，-E 扩展正则）", example: "grep -rnE \"ERROR|Exception\" ./logs/" },
          { cmd: "awk", desc: "按列提取与统计文本数据（-F 指定分隔符，$1 第一列，$NF 最后一列）", example: "awk -F':' '{print $1, $7}' /etc/passwd" },
          { cmd: "sed", desc: "流式批量替换文本（-i 直接原地修改文件，s/旧/新/g 全局替换）", example: "sed -i 's/DEBUG=True/DEBUG=False/g' .env" },
          { cmd: "wc / sort / uniq", desc: "统计行数（wc -l）、排序（sort -nr 按数字倒序）、去重计数（uniq -c）", example: "cat access.log | awk '{print $1}' | sort | uniq -c | sort -nr | head -10" },
        ],
      },
      {
        category: "🖥️ 系统监控、进程与服务",
        items: [
          { cmd: "ps / top / htop", desc: "查看进程快照（ps aux）或实时交互监控 CPU 与内存占用（top / htop）", example: "ps -ef | grep python" },
          { cmd: "kill / pkill", desc: "终止进程（kill -9 PID 强制杀死，pkill -f 按完整命令行匹配批量结束）", example: "pkill -f \"uvicorn main:app\"" },
          { cmd: "df / du / free", desc: "磁盘分区剩余空间（df -h）、目录占用大小（du -sh *）、内存使用（free -h）", example: "df -h && free -h && du -sh ./*" },
          { cmd: "systemctl", desc: "管理 systemd 系统服务（start 启动，restart 重启，status 状态，enable 开机自启）", example: "systemctl status nginx --no-pager" },
          { cmd: "journalctl", desc: "查看 systemd 服务日志（-u 指定服务名，-f 实时跟踪，--since 今天）", example: "journalctl -u nginx -f -n 50" },
        ],
      },
      {
        category: "🌐 网络排查与远程传输",
        items: [
          { cmd: "ss / lsof", desc: "查看监听端口与占用进程（ss -tulpn 极速替代 netstat，lsof -i :8080 查端口）", example: "ss -tulpn | grep 8080" },
          { cmd: "curl", desc: "测试接口与下载（-s 静默，-o 保存文件，-X POST 发请求，-H 加请求头）", example: "curl -s http://127.0.0" },
          { cmd: "scp / rsync", desc: "跨服务器安全传输文件（rsync -avz 支持断点续传与增量同步）", example: "rsync -avz --progress ./dist/ user@192.168.1.10:/var/www/" },
        ],
      },
    ],
  },

  python: {
    label: "Python & Pip",
    docTitle: "🌐 Python 3 官方文档 ↗",
    docUrl: "https://python.org",
    groups: [
      {
        category: "🐍 解释器运行与单行调试",
        items: [
          { cmd: "python -m", desc: "以模块方式运行标准库或工具（内置 HTTP 静态文件服务器、模块路径定位）", example: "python -m http.server 8000" },
          { cmd: "python -c", desc: "在命令行直接执行单行 Python 代码片段（快速验证正则、编码或路径）", example: "python -c \"import sys, os; print(sys.version, os.getcwd())\"" },
          { cmd: "python -i", desc: "执行完脚本后不退出，直接进入交互式 REPL 控制台检查变量状态", example: "python -i main.py" },
          { cmd: "python -m pdb", desc: "使用 Python 内置命令行调试器逐行断点调试脚本", example: "python -m pdb app.py" },
          { cmd: "python -m json.tool", desc: "将杂乱压缩的 JSON 字符串或接口响应格式化缩进并高亮输出", example: "curl -s http://127.0.0 | python -m json.tool" },
        ],
      },
      {
        category: "📦 虚拟环境 (venv) 管理",
        items: [
          { cmd: "python -m venv", desc: "在当前项目创建隔离的独立 Python 虚拟环境（推荐命名 .venv）", example: "python -m venv .venv" },
          { cmd: "激活虚拟环境 (Win)", desc: "在 Windows CMD 下激活当前目录的 .venv 虚拟环境", example: ".venv\\Scripts\\activate.bat" },
          { cmd: "激活虚拟环境 (Linux)", desc: "在 Linux/macOS Bash 下激活当前目录的 .venv 虚拟环境", example: "source .venv/bin/activate" },
          { cmd: "deactivate", desc: "退出当前已激活的 Python 虚拟环境，恢复系统全局环境", example: "deactivate" },
        ],
      },
      {
        category: "🛠️ Pip 包管理与镜像加速",
        items: [
          { cmd: "pip install -r", desc: "根据依赖清单批量安装（-U 升级到最新版，--no-cache-dir 跳过缓存）", example: "pip install -r requirements.txt" },
          { cmd: "pip freeze", desc: "导出当前环境已安装的所有第三方包及精确版本号到 requirements.txt", example: "pip freeze > requirements.txt" },
          { cmd: "pip list --outdated", desc: "查看所有可升级的过期依赖包及当前版本/最新版本对比", example: "pip list --outdated" },
          { cmd: "pip show", desc: "查看某个已安装包的详细元数据、安装路径及依赖树关系", example: "pip show fastapi" },
          { cmd: "pip install -i", desc: "使用国内高速镜像源（清华/阿里云）临时安装依赖包", example: "pip install fastapi uvicorn -i https://tsinghua.edu.cn" },
        ],
      },
      {
        category: "🚀 常用 Web / 测试 / 打包命令",
        items: [
          { cmd: "uvicorn", desc: "启动 FastAPI/ASGI 服务（--reload 代码热重载，--host 0.0.0.0 允许局域网访问）", example: "uvicorn backend.main:app --host 0.0.0.0 --port 8080 --reload" },
          { cmd: "pytest", desc: "运行自动化单元测试（-v 显示详细用例名，-s 允许打印 print 输出，-k 过滤用例）", example: "pytest -v -s" },
          { cmd: "pyinstaller", desc: "将 Python 脚本打包为独立单文件可执行程序（-F 单文件，-w 无控制台黑框）", example: "pyinstaller -F -w tray_app.py" },
        ],
      },
    ],
  },

  mysql: {
    label: "MySQL 数据库",
    docTitle: "🌐 MySQL 8.0 官方手册 ↗",
    docUrl: "https://mysql.com",
    groups: [
      {
        category: "🔌 命令行连接与备份恢复",
        items: [
          { cmd: "mysql -u -p", desc: "连接 MySQL 服务器（-h 主机，-P 端口，--default-character-set=utf8mb4 防乱码）", example: "mysql -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4" },
          { cmd: "mysql -e", desc: "不进入交互模式，直接在命令行执行单条 SQL 语句并输出结果", example: "mysql -u root -p -e \"SHOW DATABASES;\"" },
          { cmd: "mysqldump (备份)", desc: "导出完整数据库结构与数据（--single-transaction 保证 InnoDB 热备不锁表）", example: "mysqldump -u root -p --single-transaction --routines --triggers mydb > mydb_backup.sql" },
          { cmd: "mysql < (恢复)", desc: "将本地 .sql 备份脚本导入还原到指定数据库中", example: "mysql -u root -p mydb < mydb_backup.sql" },
        ],
      },
      {
        category: "🗄️ 数据库与表结构操作 (DDL)",
        items: [
          { cmd: "SHOW DATABASES / TABLES", desc: "查看所有数据库、当前库所有表、或查看建表完整语句（SHOW CREATE TABLE）", example: "SHOW TABLES; DESC users;" },
          { cmd: "CREATE DATABASE", desc: "创建支持完整 Emoji 与中文的 utf8mb4 编码数据库", example: "CREATE DATABASE app_db DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" },
          { cmd: "ALTER TABLE", desc: "在线修改表结构（新增字段 ADD COLUMN、添加普通/唯一索引 ADD INDEX）", example: "ALTER TABLE users ADD COLUMN status TINYINT NOT NULL DEFAULT 1 COMMENT '状态', ADD INDEX idx_status (status);" },
          { cmd: "SHOW INDEX", desc: "查看数据表已建立的所有索引及基数（Cardinality）分布情况", example: "SHOW INDEX FROM users;" },
        ],
      },
      {
        category: "📝 数据增删改查与聚合 (DML)",
        items: [
          { cmd: "SELECT 分页与排序", desc: "条件查询、多字段排序与分页限制（生产环境务必指定具体字段避免 SELECT *）", example: "SELECT id, username, created_at FROM users WHERE status = 1 ORDER BY id DESC LIMIT 0, 20;" },
          { cmd: "GROUP BY + HAVING", desc: "按维度分组聚合统计（COUNT/SUM/AVG），并用 HAVING 过滤分组结果", example: "SELECT status, COUNT(*) AS total FROM orders GROUP BY status HAVING total > 10;" },
          { cmd: "INSERT ... ON DUPLICATE", desc: "插入数据，若主键或唯一索引冲突则自动转为更新操作（Upsert）", example: "INSERT INTO settings (k, v) VALUES ('theme', 'dark') ON DUPLICATE KEY UPDATE v = VALUES(v);" },
          { cmd: "UPDATE / DELETE (安全)", desc: "批量更新或删除记录（执行前强烈建议先用相同 WHERE 条件 SELECT 验证行数）", example: "UPDATE users SET status = 0 WHERE last_login < '2025-01-01' LIMIT 100;" },
        ],
      },
      {
        category: "🚀 性能调优、锁排查与权限",
        items: [
          { cmd: "EXPLAIN", desc: "分析慢查询 SQL 的执行计划（重点关注 type 是否为 ALL 全表扫描、key 是否命中索引）", example: "EXPLAIN SELECT * FROM orders WHERE user_id = 10086;" },
          { cmd: "SHOW PROCESSLIST", desc: "查看当前所有活跃连接、正在执行的 SQL 及锁等待状态（KILL ID 可终止慢查询）", example: "SHOW FULL PROCESSLIST;" },
          { cmd: "慢查询与连接数配置", desc: "查看最大连接数上限、当前并发连接数以及慢查询日志开关状态", example: "SHOW VARIABLES LIKE 'max_connections'; SHOW STATUS LIKE 'Threads_connected';" },
          { cmd: "CREATE USER & GRANT", desc: "创建指定网段访问账号并授予特定数据库读写权限（MySQL 8.0+ 标准语法）", example: "CREATE USER 'app'@'%' IDENTIFIED BY 'StrongPass123!'; GRANT SELECT, INSERT, UPDATE, DELETE ON app_db.* TO 'app'@'%'; FLUSH PRIVILEGES;" },
        ],
      },
    ],
  },
};


function loadHelpFontSize() {
  const saved = Number(localStorage.getItem("web-terminal-help-font-size"));
  if (Number.isFinite(saved) && saved >= HELP_MIN_FONT_SIZE && saved <= HELP_MAX_FONT_SIZE) {
    return saved;
  }
  return HELP_DEFAULT_FONT_SIZE;
}

let helpFontSize = loadHelpFontSize();

function applyHelpFontSize(nextSize) {
  const clamped = Math.max(HELP_MIN_FONT_SIZE, Math.min(HELP_MAX_FONT_SIZE, Math.round(nextSize)));
  helpFontSize = clamped;
  localStorage.setItem("web-terminal-help-font-size", String(clamped));

  const resetBtn = $("#helpFontResetBtn");
  if (resetBtn) {
    resetBtn.textContent = `${clamped}px`;
  }

  const dialog = $("#helpDialog");
  if (dialog) {
    dialog.style.fontFamily = TERMINAL_FONT_FAMILY;
    dialog.style.fontSize = `${clamped}px`;
  }

  const container = $("#helpCommandList");
  if (container) {
    container.style.fontFamily = TERMINAL_FONT_FAMILY;
    container.style.fontSize = `${clamped}px`;
  }
}

let currentHelpTab = "cmd";
function renderHelpCommands(keyword = "") {
  const container = $("#helpCommandList");
  if (!container) return;
  container.replaceChildren();

  // 每次渲染时同步终端字体与当前字号
  applyHelpFontSize(helpFontSize);

  const q = keyword.trim().toLowerCase();
  const isGlobal = $("#helpGlobalSearch") ? $("#helpGlobalSearch").checked && q.length > 0 : false;

  const tabConfig = HELP_DOCS[currentHelpTab] || HELP_DOCS.cmd;
  const docLink = $("#helpOfficialLink");
  if (docLink) {
    docLink.textContent = tabConfig.docTitle;
    docLink.href = tabConfig.docUrl;
  }

  document.querySelectorAll(".help-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === currentHelpTab);
  });

  const targetTabs = isGlobal ? Object.keys(HELP_DOCS) : [currentHelpTab];

  for (const tabKey of targetTabs) {
    const doc = HELP_DOCS[tabKey];
    if (!doc) continue;

    for (const group of doc.groups) {
      const matched = q
        ? group.items.filter(
            (item) =>
              item.cmd.toLowerCase().includes(q) ||
              item.desc.toLowerCase().includes(q) ||
              item.example.toLowerCase().includes(q) ||
              group.category.toLowerCase().includes(q)
          )
        : group.items;

      if (!matched.length) continue;

      const section = document.createElement("div");
      section.style.cssText =
        "background: var(--panel-dark); border: 1px solid var(--border); border-radius: 8px; padding: 10px 14px;";

      const title = document.createElement("div");
      title.style.cssText =
        "font-weight: 700; font-size: 1.05em; color: var(--accent-soft, #548af7); margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center;";
      title.textContent = isGlobal ? `[${doc.label}] ${group.category}` : group.category;
      section.appendChild(title);

      for (const item of matched) {
        const row = document.createElement("div");
        row.style.cssText =
          "display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px solid rgba(57, 59, 64, 0.5);";

        const left = document.createElement("div");
        left.style.cssText = "flex: 1; min-width: 0;";

        const topLine = document.createElement("div");
        topLine.style.cssText = "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;";

        const cmdCode = document.createElement("code");
        cmdCode.style.cssText = `font-family: ${TERMINAL_FONT_FAMILY}; font-size: 0.95em; font-weight: 700; color: #e5c07b; background: var(--bg); padding: 2px 7px; border-radius: 4px; border: 1px solid var(--border);`;
        cmdCode.textContent = item.cmd;

        const descSpan = document.createElement("span");
        descSpan.style.cssText = "font-size: 0.95em; color: var(--text); line-height: 1.45;";
        descSpan.textContent = item.desc;

        topLine.append(cmdCode, descSpan);

        const exLine = document.createElement("div");
        exLine.style.cssText = `margin-top: 5px; font-family: ${TERMINAL_FONT_FAMILY}; font-size: 0.9em; color: #6aab73; word-break: break-all;`;
        exLine.textContent = `$ ${item.example}`;

        left.append(topLine, exLine);

        const btnGroup = document.createElement("div");
        btnGroup.style.cssText = "display: flex; gap: 6px; flex-shrink: 0;";

        const fillBtn = document.createElement("button");
        fillBtn.className = "btn small";
        fillBtn.textContent = "📋 填入";
        fillBtn.title = "填充到当前终端输入框（不自动回车）";
        fillBtn.addEventListener("click", () => {
          closeDialog("helpDialog");
          sendCommand(item.example, false);
        });

        const runBtn = document.createElement("button");
        runBtn.className = "btn small";
        runBtn.style.color = "#6aab73";
        runBtn.textContent = "⚡ 运行";
        runBtn.title = "立即发送到当前终端并回车执行";
        runBtn.addEventListener("click", () => {
          closeDialog("helpDialog");
          sendCommand(item.example, true);
        });

        btnGroup.append(fillBtn, runBtn);
        row.append(left, btnGroup);
        section.appendChild(row);
      }

      container.appendChild(section);
    }
  }

  if (!container.children.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.style.padding = "12px";
    empty.textContent = "未找到匹配的命令，可点击右上角按钮前往官方文档检索。";
    container.appendChild(empty);
  }
}
if ($("#helpFontDecreaseBtn")) {
  $("#helpFontDecreaseBtn").addEventListener("click", () => {
    applyHelpFontSize(helpFontSize - 1);
  });
}

if ($("#helpFontIncreaseBtn")) {
  $("#helpFontIncreaseBtn").addEventListener("click", () => {
    applyHelpFontSize(helpFontSize + 1);
  });
}

if ($("#helpFontResetBtn")) {
  $("#helpFontResetBtn").addEventListener("click", () => {
    applyHelpFontSize(HELP_DEFAULT_FONT_SIZE);
  });
}

if ($("#helpDialog")) {
  $("#helpDialog").addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();

      if (event.deltaY < 0) {
        applyHelpFontSize(helpFontSize + 1);
      } else if (event.deltaY > 0) {
        applyHelpFontSize(helpFontSize - 1);
      }
    },
    { passive: false }
  );
}


document.querySelectorAll(".help-tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentHelpTab = btn.dataset.tab || "cmd";
    const keyword = $("#helpSearchInput") ? $("#helpSearchInput").value : "";
    renderHelpCommands(keyword);
  });
});

if ($("#helpButton")) {
  $("#helpButton").addEventListener("click", () => {
    if ($("#helpSearchInput")) $("#helpSearchInput").value = "";
    renderHelpCommands("");
    showDialog($("#helpDialog"));
    if ($("#helpSearchInput")) $("#helpSearchInput").focus();
  });
}

if ($("#helpSearchInput")) {
  $("#helpSearchInput").addEventListener("input", (e) => {
    renderHelpCommands(e.target.value);
  });
}

if ($("#helpGlobalSearch")) {
  $("#helpGlobalSearch").addEventListener("change", () => {
    const keyword = $("#helpSearchInput") ? $("#helpSearchInput").value : "";
    renderHelpCommands(keyword);
  });
}
// ----------------------------
// 12. 本地代码文件编辑器 (加载 / 高亮 / Ctrl+S 保存)
// ----------------------------

const FILE_EDITOR_DEFAULT_FONT_SIZE = 14;
const FILE_EDITOR_MIN_FONT_SIZE = 11;
const FILE_EDITOR_MAX_FONT_SIZE = 30;

let fileEditorFontSize = (() => {
  const saved = Number(localStorage.getItem("web-terminal-file-editor-font-size"));
  return Number.isFinite(saved) &&
    saved >= FILE_EDITOR_MIN_FONT_SIZE &&
    saved <= FILE_EDITOR_MAX_FONT_SIZE
    ? saved
    : FILE_EDITOR_DEFAULT_FONT_SIZE;
})();

function updateFileEditorView() {
  const textarea = $("#fileContentText");
  const lineNumbers = $("#fileLineNumbers");
  if (!textarea) return;

  const text = textarea.value;
  if (lineNumbers) {
    const count = Math.max(1, text.split("\n").length);
    lineNumbers.textContent = Array.from({ length: count }, (_, i) => String(i + 1)).join("\n");
    lineNumbers.scrollTop = textarea.scrollTop;
  }

  const highlightLayer = ensureHighlightLayer(textarea, "fileHighlightLayer");
  if (highlightLayer) {
    highlightLayer.innerHTML = renderCommandCodeHighlight(text);
    highlightLayer.scrollTop = textarea.scrollTop;
    highlightLayer.scrollLeft = textarea.scrollLeft;
  }
}

// 第 1940 行附近：修改 applyFileEditorFontSize
function applyFileEditorFontSize(nextSize) {
  const clamped = Math.max(
    FILE_EDITOR_MIN_FONT_SIZE,
    Math.min(FILE_EDITOR_MAX_FONT_SIZE, Math.round(nextSize))
  );
  fileEditorFontSize = clamped;
  localStorage.setItem("web-terminal-file-editor-font-size", String(clamped));

  const resetBtn = $("#fileFontResetBtn");
  if (resetBtn) {
    resetBtn.textContent = `${clamped}px`;
  }

  const sharedFont = "'Cascadia Code', Consolas, 'Microsoft YaHei', monospace";
  const targets = [$("#fileLineNumbers"), $("#fileHighlightLayer"), $("#fileContentText")];
  for (const el of targets) {
    if (!el) continue;
    el.style.setProperty("font-family", sharedFont, "important");
    el.style.setProperty("font-size", `${clamped}px`, "important");
    el.style.setProperty("line-height", "1.5", "important");
  }
  updateFileEditorView();
}

async function loadFileIntoEditor(targetPath = null) {
  const pathInput = $("#filePathInput");
  const path = (targetPath !== null ? targetPath : pathInput?.value || "").trim();
  if (!path) {
    alert("请输入要打开的文件路径");
    pathInput?.focus();
    return;
  }

  try {
    if ($("#fileEditorStatus")) {
      $("#fileEditorStatus").textContent = "正在加载文件...";
    }
    const res = await api(`/api/file?path=${encodeURIComponent(path)}`);
    if (pathInput) pathInput.value = res.path;
    if ($("#fileContentText")) {
      $("#fileContentText").value = res.content;
      $("#fileContentText").scrollTop = 0;
      $("#fileContentText").scrollLeft = 0;
    }
    if ($("#fileEditorDialogTitle")) {
      const fileName = res.path.split(/[\\/]/).pop();
      $("#fileEditorDialogTitle").textContent = `📄 ${fileName}`;
    }
    if ($("#fileEditorStatus")) {
      $("#fileEditorStatus").textContent = `已加载 (${res.encoding})：${res.path}`;
    }
    updateFileEditorView();
    $("#fileContentText")?.focus();
  } catch (error) {
    if ($("#fileEditorStatus")) {
      $("#fileEditorStatus").textContent = `加载失败：${error.message}`;
    }
    reportError(error);
  }
}

async function saveFileFromEditor() {
  const path = ($("#filePathInput")?.value || "").trim();
  const content = $("#fileContentText")?.value ?? "";

  if (!path) {
    alert("请先填写保存路径");
    $("#filePathInput")?.focus();
    return;
  }

  try {
    const res = await api("/api/file", {
      method: "PUT",
      body: { path, content },
    });
    const now = new Date().toLocaleTimeString();
    if ($("#fileEditorStatus")) {
      $("#fileEditorStatus").textContent = `✅ 已保存 (${now})：${res.path}`;
    }
    setStatus(`文件已保存：${res.path}`);
  } catch (error) {
    if ($("#fileEditorStatus")) {
      $("#fileEditorStatus").textContent = `❌ 保存失败：${error.message}`;
    }
    reportError(error);
  }
}
const expandedBrowserDirs = new Set();
let activeBrowserFilePath = "";

function getFileIcon(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".py")) return "🐍";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "🌐";
  if (lower.endsWith(".js") || lower.endsWith(".ts")) return "📜";
  if (lower.endsWith(".css")) return "🎨";
  if (lower.endsWith(".json") || lower.endsWith(".yml") || lower.endsWith(".yaml")) return "⚙️";
  if (lower.endsWith(".sql") || lower.endsWith(".db")) return "🗄️";
  if (lower.endsWith(".bat") || lower.endsWith(".ps1") || lower.endsWith(".sh")) return "⚡";
  if (lower.endsWith(".md") || lower.endsWith(".txt") || lower.endsWith(".log")) return "📝";
  return "📄";
}

async function renderFileBrowserRoot(rootPath = "") {
  const treeEl = $("#fileBrowserTree");
  if (!treeEl) return;
  treeEl.textContent = "加载目录中...";

  try {
    const data = await api(`/api/fs/list?path=${encodeURIComponent(rootPath)}`);
    treeEl.replaceChildren();

    // 顶部显示返回上级目录入口
    if (data.parent) {
      const upRow = document.createElement("div");
      upRow.className = "fb-node";
      upRow.style.color = "#56a8f5";
      upRow.innerHTML = `<span class="fb-arrow"></span><span>⬆️</span><span>.. (返回上级)</span>`;
      upRow.addEventListener("click", () => renderFileBrowserRoot(data.parent));
      treeEl.appendChild(upRow);
    }

    await appendBrowserNodes(treeEl, data.items, 0);
  } catch (error) {
    treeEl.textContent = `加载失败: ${error.message}`;
  }
}

async function appendBrowserNodes(container, items, depth) {
  if (!items || items.length === 0) {
    if (depth === 0) {
      const empty = document.createElement("div");
      empty.className = "hint";
      empty.style.padding = "8px";
      empty.textContent = "(空文件夹)";
      container.appendChild(empty);
    }
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "fb-node";
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.title = item.path;

    if (item.is_dir) {
      const isOpen = expandedBrowserDirs.has(item.path);
      const arrow = document.createElement("span");
      arrow.className = "fb-arrow";
      arrow.textContent = isOpen ? "▼" : "▶";

      const icon = document.createElement("span");
      icon.textContent = isOpen ? "📂" : "📁";

      const label = document.createElement("span");
      label.textContent = item.name;
      label.style.overflow = "hidden";
      label.style.textOverflow = "ellipsis";

      row.append(arrow, icon, label);
      container.appendChild(row);

      const childWrap = document.createElement("div");
      container.appendChild(childWrap);

      if (isOpen) {
        try {
          const sub = await api(`/api/fs/list?path=${encodeURIComponent(item.path)}`);
          await appendBrowserNodes(childWrap, sub.items, depth + 1);
        } catch {
          // 忽略无权限子目录
        }
      }

      row.addEventListener("click", async () => {
        if (expandedBrowserDirs.has(item.path)) {
          expandedBrowserDirs.delete(item.path);
          arrow.textContent = "▶";
          icon.textContent = "📁";
          childWrap.replaceChildren();
        } else {
          expandedBrowserDirs.add(item.path);
          arrow.textContent = "▼";
          icon.textContent = "📂";
          childWrap.textContent = "加载中...";
          try {
            const sub = await api(`/api/fs/list?path=${encodeURIComponent(item.path)}`);
            childWrap.replaceChildren();
            await appendBrowserNodes(childWrap, sub.items, depth + 1);
          } catch (err) {
            childWrap.textContent = "";
            reportError(err);
          }
        }
      });
    } else {
      if (activeBrowserFilePath === item.path) {
        row.classList.add("active");
      }

      const spacer = document.createElement("span");
      spacer.className = "fb-arrow";

      const icon = document.createElement("span");
      icon.textContent = getFileIcon(item.name);

      const label = document.createElement("span");
      label.textContent = item.name;
      label.style.overflow = "hidden";
      label.style.textOverflow = "ellipsis";

      row.append(spacer, icon, label);
      container.appendChild(row);

      row.addEventListener("click", () => {
        activeBrowserFilePath = item.path;
        document.querySelectorAll("#fileBrowserTree .fb-node").forEach((n) => n.classList.remove("active"));
        row.classList.add("active");
        loadFileIntoEditor(item.path);
      });
    }
  }
}

document.querySelectorAll(".fb-root-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    expandedBrowserDirs.clear();
    renderFileBrowserRoot(btn.dataset.root || "");
  });
});

function openFileEditorDialog(presetPath = "") {
  showDialog($("#fileEditorDialog"));
  applyFileEditorFontSize(fileEditorFontSize);

  if ($("#fileBrowserTree") && !$("#fileBrowserTree").children.length) {
    renderFileBrowserRoot("");
  }

  const pathInput = $("#filePathInput");
  if (presetPath && pathInput) {
    pathInput.value = presetPath;
    loadFileIntoEditor(presetPath);
  } else {
    updateFileEditorView();
    (pathInput?.value ? $("#fileContentText") : pathInput)?.focus();
  }
}


if ($("#fileEditorButton")) {
  $("#fileEditorButton").addEventListener("click", () => openFileEditorDialog());
}

if ($("#loadFileButton")) {
  $("#loadFileButton").addEventListener("click", () => loadFileIntoEditor());
}

if ($("#filePathInput")) {
  $("#filePathInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      loadFileIntoEditor();
    }
  });
}

if ($("#saveFileButton")) {
  $("#saveFileButton").addEventListener("click", saveFileFromEditor);
}

if ($("#runFileInTermButton")) {
  $("#runFileInTermButton").addEventListener("click", async () => {
    const path = ($("#filePathInput")?.value || "").trim();
    if (!path) return;
    await saveFileFromEditor();
    closeDialog("fileEditorDialog");
    if (path.toLowerCase().endsWith(".py")) {
      sendCommand(`python "${path}"`, true);
    } else {
      sendCommand(`"${path}"`, true);
    }
  });
}

if ($("#fileFontDecreaseBtn")) {
  $("#fileFontDecreaseBtn").addEventListener("click", () => {
    applyFileEditorFontSize(fileEditorFontSize - 1);
    $("#fileContentText")?.focus();
  });
}

if ($("#fileFontIncreaseBtn")) {
  $("#fileFontIncreaseBtn").addEventListener("click", () => {
    applyFileEditorFontSize(fileEditorFontSize + 1);
    $("#fileContentText")?.focus();
  });
}

if ($("#fileFontResetBtn")) {
  $("#fileFontResetBtn").addEventListener("click", () => {
    applyFileEditorFontSize(FILE_EDITOR_DEFAULT_FONT_SIZE);
    $("#fileContentText")?.focus();
  });
}

if ($("#fileEditorDialog")) {
  $("#fileEditorDialog").addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();

      if (event.deltaY < 0) {
        applyFileEditorFontSize(fileEditorFontSize + 1);
      } else if (event.deltaY > 0) {
        applyFileEditorFontSize(fileEditorFontSize - 1);
      }
    },
    { passive: false }
  );
}

if ($("#fileContentText")) {
  $("#fileContentText").addEventListener("input", updateFileEditorView);

  $("#fileContentText").addEventListener("scroll", () => {
    const textarea = $("#fileContentText");
    if ($("#fileLineNumbers")) {
      $("#fileLineNumbers").scrollTop = textarea.scrollTop;
    }
    const layer = document.getElementById("fileHighlightLayer");
    if (layer) {
      layer.scrollTop = textarea.scrollTop;
      layer.scrollLeft = textarea.scrollLeft;
    }
  });

  $("#fileContentText").addEventListener("keydown", (event) => {
    // Ctrl + S 快捷保存
    if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveFileFromEditor();
      return;
    }

    // Tab 键插入 4 个空格
    if (event.key === "Tab") {
      event.preventDefault();
      const textarea = event.target;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.value = textarea.value.slice(0, start) + "    " + textarea.value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + 4;
      updateFileEditorView();
    }
  });
}
// 弹窗一键全屏切换工具
function bindDialogFullscreen(dialogId, btnId, onToggle = null) {
  const dialog = document.getElementById(dialogId);
  const btn = document.getElementById(btnId);
  if (!dialog || !btn) return;

  btn.addEventListener("click", () => {
    const isFull = dialog.classList.toggle("dialog-fullscreen");
    btn.textContent = isFull ? "❐ 还原" : "□ 全屏";
    btn.title = isFull ? "还原窗口大小" : "全屏显示";
    if (typeof onToggle === "function") {
      requestAnimationFrame(onToggle);
    }
  });
}

bindDialogFullscreen("editorDialog", "editorFullscreenBtn", () => {
  updateLineNumbers();
  $("#editorText")?.focus();
});

bindDialogFullscreen("fileEditorDialog", "fileEditorFullscreenBtn", () => {
  updateFileEditorView();
  $("#fileContentText")?.focus();
});
if ($("#copyFileContentButton")) {
  $("#copyFileContentButton").addEventListener("click", async () => {
    const content = $("#fileContentText")?.value ?? "";
    if (!content) {
      setStatus("当前文件内容为空，无需复制");
      return;
    }

    const btn = $("#copyFileContentButton");
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(content);
      } else {
        // 兼容非 HTTPS 环境的剪贴板回退方案
        const temp = document.createElement("textarea");
        temp.value = content;
        temp.style.position = "fixed";
        temp.style.opacity = "0";
        document.body.appendChild(temp);
        temp.select();
        document.execCommand("copy");
        document.body.removeChild(temp);
      }

      const originalText = btn.textContent;
      btn.textContent = "✅ 已复制";
      btn.style.color = "#85c46c";
      if ($("#fileEditorStatus")) {
        $("#fileEditorStatus").textContent = `✅ 已复制全部内容到剪贴板（共 ${content.length} 字符）`;
      }
      setStatus("已复制文件内容到剪贴板");

      setTimeout(() => {
        btn.textContent = originalText;
        btn.style.color = "";
      }, 1800);
    } catch (error) {
      reportError(new Error(`复制失败：${error.message}`));
    }
  });
}

start();

