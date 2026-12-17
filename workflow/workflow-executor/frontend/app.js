let workflows = [];
let currentWfIndex = 0;
let activeStepUid = null;
let currentMode = 'edit'; // 'edit' | 'run'
let sortableInstance = null;

// 运行态上下文记忆: { [step_uid]: { inputs: {}, output: "...", rendered: "...", status: "done" | "error" } }
let runContext = {};

const ACTION_META = {
  llm: { label: 'LLM 大模型', badge: 'bg-purple-500/20 text-purple-300 border-purple-500/40' },
  python: { label: 'Python 脚本', badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  http: { label: 'HTTP 请求', badge: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  mysql: { label: 'MySQL 查询/写入', badge: 'bg-blue-500/20 text-blue-300 border-blue-500/40' },
  excel: { label: '导出 Excel', badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' }
};

function getCurrentWf() {
  return workflows[currentWfIndex];
}

function getActiveStep() {
  const wf = getCurrentWf();
  return wf ? wf.steps.find(s => s.uid === activeStepUid) : null;
}

// 初始化加载
async function init() {
  const res = await fetch('/api/workflows');
  workflows = await res.json();
  const wf = getCurrentWf();
  document.getElementById('wf-name-input').value = wf.name;
  document.getElementById('wf-name-input').addEventListener('input', (e) => {
    wf.name = e.target.value;
  });

  if (wf.steps.length > 0) {
    activeStepUid = wf.steps[0].uid;
  }
  initSortable();
  renderAll();
}

function initSortable() {
  const el = document.getElementById('step-list');
  sortableInstance = new Sortable(el, {
    handle: '.drag-handle',
    animation: 150,
    ghostClass: 'sortable-ghost',
    onEnd: function (evt) {
      const wf = getCurrentWf();
      const moved = wf.steps.splice(evt.oldIndex, 1)[0];
      wf.steps.splice(evt.newIndex, 0, moved);
      renderAll();
    }
  });
}

function switchMode(mode) {
  currentMode = mode;
  const btnEdit = document.getElementById('btn-mode-edit');
  const btnRun = document.getElementById('btn-mode-run');
  const panelEdit = document.getElementById('panel-edit');
  const panelRun = document.getElementById('panel-run');
  const addWrapper = document.getElementById('add-step-wrapper');

  if (mode === 'edit') {
    btnEdit.className = 'px-3.5 py-1.5 rounded-md transition bg-emerald-500/20 text-emerald-400 border border-emerald-500/40';
    btnRun.className = 'px-3.5 py-1.5 rounded-md transition text-slate-400 hover:text-slate-200';
    panelEdit.classList.remove('hidden');
    panelRun.classList.add('hidden');
    addWrapper.classList.remove('hidden');
    document.getElementById('sidebar-title').innerText = 'Pipeline Steps (可拖拽排序)';
    if (sortableInstance) sortableInstance.option('disabled', false);
  } else {
    btnRun.className = 'px-3.5 py-1.5 rounded-md transition bg-cyan-500/20 text-cyan-400 border border-cyan-500/40';
    btnEdit.className = 'px-3.5 py-1.5 rounded-md transition text-slate-400 hover:text-slate-200';
    panelRun.classList.remove('hidden');
    panelEdit.classList.add('hidden');
    addWrapper.classList.add('hidden');
    document.getElementById('sidebar-title').innerText = 'Execution Flow (点击切换节点)';
    if (sortableInstance) sortableInstance.option('disabled', true);
  }
  renderAll();
}

// 校验模板中引用的上游变量是否有效（防拖拽顺序错乱）
function validateStepReferences(stepIndex) {
  const wf = getCurrentWf();
  const step = wf.steps[stepIndex];
  const validUpstreamUids = new Set(wf.steps.slice(0, stepIndex).map(s => s.uid));
  const regex = /\{\{\s*(node_[a-zA-Z0-9_]+)\.output\s*\}\}/g;
  let match;
  const invalidRefs = [];
  while ((match = regex.exec(step.template || '')) !== null) {
    if (!validUpstreamUids.has(match[1])) {
      invalidRefs.push(match[1]);
    }
  }
  return invalidRefs;
}

function renderAll() {
  renderStepList();
  if (currentMode === 'edit') {
    renderEditPanel();
  } else {
    renderRunPanel();
  }
}

// 渲染左侧流水线列表
function renderStepList() {
  const wf = getCurrentWf();
  const listEl = document.getElementById('step-list');
  document.getElementById('step-count').innerText = `${wf.steps.length} steps`;

  listEl.innerHTML = wf.steps.map((step, idx) => {
    const isActive = step.uid === activeStepUid;
    const meta = ACTION_META[step.action?.type || 'llm'];
    const invalidRefs = validateStepReferences(idx);
    const state = runContext[step.uid];

    let statusIcon = '';
    if (currentMode === 'run') {
      if (state?.status === 'done') statusIcon = '<span class="text-emerald-400 font-bold">✓</span>';
      else if (state?.status === 'error') statusIcon = '<span class="text-rose-400 font-bold">✗</span>';
      else statusIcon = '<span class="text-slate-600">○</span>';
    }

    return `
      <div onclick="selectStep('${step.uid}')"
        class="group p-3 rounded-lg border cursor-pointer transition relative ${
          isActive
            ? 'bg-slate-800/90 border-emerald-500/70 shadow-lg shadow-emerald-950/20'
            : 'bg-slate-900/50 border-slate-800/80 hover:border-slate-700'
        }">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            ${currentMode === 'edit'
              ? `<span class="drag-handle cursor-grab text-slate-600 hover:text-slate-300 px-0.5 font-mono">⋮⋮</span>`
              : statusIcon
            }
            <span class="text-xs font-mono text-slate-500">#${idx + 1}</span>
            <span class="text-sm font-medium text-slate-100 truncate">${escapeHtml(step.title || '未命名步骤')}</span>
          </div>
          ${currentMode === 'edit' ? `
            <button onclick="deleteStep(event, '${step.uid}')" title="删除步骤"
              class="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-rose-400 text-xs px-1 transition">
              ✕
            </button>
          ` : ''}
        </div>

        <div class="mt-2 flex items-center justify-between">
          <span class="text-[11px] font-mono px-2 py-0.5 rounded border ${meta.badge}">${meta.label}</span>
          <span class="text-[10px] font-mono text-slate-500">${step.uid}</span>
        </div>

        ${invalidRefs.length > 0 ? `
          <div class="mt-2 text-[11px] text-rose-400 bg-rose-950/40 border border-rose-500/30 rounded px-2 py-1 font-mono">
            ⚠️ 引用顺序异常: ${invalidRefs.join(', ')}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function selectStep(uid) {
  activeStepUid = uid;
  renderAll();
}

function addNewStep() {
  const wf = getCurrentWf();
  const uid = 'node_' + Math.random().toString(36).substring(2, 6);
  wf.steps.push({
    uid,
    title: `新步骤 ${wf.steps.length + 1}`,
    inputs: [],
    template: '',
    action: { type: 'llm', config: { base_url: 'https://deepseek.com', model: 'deepseek-chat', api_key: '' } }
  });
  activeStepUid = uid;
  renderAll();
}

function deleteStep(e, uid) {
  e.stopPropagation();
  const wf = getCurrentWf();
  wf.steps = wf.steps.filter(s => s.uid !== uid);
  if (activeStepUid === uid) {
    activeStepUid = wf.steps[0]?.uid || null;
  }
  renderAll();
}

// ==================== 编排模式渲染 ====================
function renderEditPanel() {
  const panel = document.getElementById('panel-edit');
  const step = getActiveStep();
  if (!step) {
    panel.innerHTML = `<div class="text-center text-slate-500 py-20 font-mono">请先在左侧添加或选择一个步骤节点</div>`;
    return;
  }

  const wf = getCurrentWf();
  const stepIndex = wf.steps.findIndex(s => s.uid === step.uid);
  const upstreamSteps = wf.steps.slice(0, stepIndex);

  panel.innerHTML = `
    <!-- 基础信息 -->
    <div class="bg-[#0d1320] border border-slate-800 rounded-xl p-5 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-800 pb-3">
        <h2 class="text-sm font-mono text-emerald-400 uppercase tracking-wider">1. 节点基础定义</h2>
        <span class="text-xs font-mono text-slate-500">ID: ${step.uid}</span>
      </div>
      <div>
        <label class="block text-xs text-slate-400 mb-1.5">步骤名称</label>
        <input type="text" value="${escapeHtml(step.title)}"
          oninput="updateStepField('title', this.value)"
          class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none" />
      </div>
    </div>

    <!-- 输入参数定义 -->
    <div class="bg-[#0d1320] border border-slate-800 rounded-xl p-5 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-800 pb-3">
        <h2 class="text-sm font-mono text-emerald-400 uppercase tracking-wider">2. 交互式输入参数 (Inputs)</h2>
        <button onclick="addInputParam()"
          class="text-xs font-mono px-2.5 py-1 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20">
          + 新增输入字段
        </button>
      </div>

      ${step.inputs.length === 0 ? `<p class="text-xs text-slate-500 font-mono">当前步骤无需人工输入参数，可直接依赖上游输出执行。</p>` : ''}

      <div class="space-y-3">
        ${step.inputs.map((inp, i) => `
          <div class="grid grid-cols-12 gap-2 items-center bg-slate-950/70 p-2.5 rounded-lg border border-slate-800/80">
            <div class="col-span-3">
              <input type="text" placeholder="变量名 (如 topic)" value="${escapeHtml(inp.name)}"
                oninput="updateInputParam(${i}, 'name', this.value)"
                class="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-emerald-300" />
            </div>
            <div class="col-span-3">
              <input type="text" placeholder="显示标签 (如 文章主题)" value="${escapeHtml(inp.label)}"
                oninput="updateInputParam(${i}, 'label', this.value)"
                class="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200" />
            </div>
            <div class="col-span-2">
              <select onchange="updateInputParam(${i}, 'type', this.value)"
                class="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-xs text-slate-300">
                <option value="text" ${inp.type === 'text' ? 'selected' : ''}>单行文本</option>
                <option value="textarea" ${inp.type === 'textarea' ? 'selected' : ''}>多行文本</option>
                <option value="select" ${inp.type === 'select' ? 'selected' : ''}>下拉选择</option>
              </select>
            </div>
            <div class="col-span-3">
              ${inp.type === 'select'
                ? `<input type="text" placeholder="选项逗号分隔: A,B" value="${escapeHtml((inp.options || []).join(','))}"
                     oninput="updateInputParam(${i}, 'options', this.value.split(',').map(s => s.trim()).filter(Boolean))"
                     class="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-300" />`
                : `<input type="text" placeholder="默认值 (可选)" value="${escapeHtml(inp.default || '')}"
                     oninput="updateInputParam(${i}, 'default', this.value)"
                     class="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-300" />`
              }
            </div>
            <div class="col-span-1 text-right">
              <button onclick="removeInputParam(${i})" title="删除参数"
                class="text-slate-500 hover:text-rose-400 text-xs px-2 py-1 transition">
                ✕
              </button>
            </div>
          </div>
        `).join('')}
      </div>
    </div>

    <!-- 调用模板 (Jinja2) -->
    <div class="bg-[#0d1320] border border-slate-800 rounded-xl p-5 space-y-3">
      <div class="flex items-center justify-between border-b border-slate-800 pb-3">
        <h2 class="text-sm font-mono text-emerald-400 uppercase tracking-wider">3. 调用模板 (Jinja2 Template)</h2>
        <span class="text-xs font-mono text-slate-500">点击下方变量标签可快捷插入</span>
      </div>

      <div class="flex flex-wrap gap-1.5">
        ${step.inputs.map(inp => `
          <button onclick="insertTemplateVar('{{ ${inp.name} }}')"
            class="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/20 transition">
            + {{ ${inp.name} }}
          </button>
        `).join('')}
        ${upstreamSteps.map((up, idx) => `
          <button onclick="insertTemplateVar('{{ ${up.uid}.output }}')"
            class="text-[11px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/20 transition">
            + #${idx + 1} ${escapeHtml(up.title)}输出
          </button>
        `).join('')}
      </div>

      <textarea id="template-editor" rows="7"
        oninput="updateStepField('template', this.value)"
        placeholder="在此编写 Jinja2 提示词、Python 代码、SQL 语句或 JSON 请求体..."
        class="w-full bg-slate-950 border border-slate-800 rounded-lg p-3 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none leading-relaxed">${escapeHtml(step.template || '')}</textarea>
    </div>

    <!-- 执行操作配置 -->
    <div class="bg-[#0d1320] border border-slate-800 rounded-xl p-5 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-800 pb-3">
        <h2 class="text-sm font-mono text-emerald-400 uppercase tracking-wider">4. 执行操作 (Action Executor)</h2>
      </div>

      <div>
        <label class="block text-xs text-slate-400 mb-1.5">操作类型</label>
        <select onchange="changeActionType(this.value)"
          class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none">
          <option value="llm" ${step.action.type === 'llm' ? 'selected' : ''}>🤖 调用大模型 (OpenAI / DeepSeek 兼容接口)</option>
          <option value="python" ${step.action.type === 'python' ? 'selected' : ''}>🐍 执行本地 Python 代码 (模板即代码，结果赋值给 result)</option>
          <option value="http" ${step.action.type === 'http' ? 'selected' : ''}>🌐 发送 HTTP 请求 (模板作为请求 Body)</option>
          <option value="mysql" ${step.action.type === 'mysql' ? 'selected' : ''}>🗄️ SQLAlchemy 查询/写入 MySQL (模板即 SQL 语句)</option>
          <option value="excel" ${step.action.type === 'excel' ? 'selected' : ''}>📊 保存数据到 Excel 文件 (自动解析 JSON 列表或文本)</option>
        </select>
      </div>

      <div class="pt-2">
        ${renderActionConfigFields(step.action)}
      </div>
    </div>
  `;
}

function renderActionConfigFields(action) {
  const cfg = action.config || {};
  if (action.type === 'llm') {
    return `
      <div class="grid grid-cols-2 gap-4">
        <div>
          <label class="block text-xs text-slate-400 mb-1">Base URL</label>
          <input type="text" value="${escapeHtml(cfg.base_url || 'https://deepseek.com')}"
            oninput="updateActionConfig('base_url', this.value)"
            class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">模型名称 (Model)</label>
          <input type="text" value="${escapeHtml(cfg.model || 'deepseek-chat')}"
            oninput="updateActionConfig('model', this.value)"
            class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        </div>
        <div class="col-span-2">
          <label class="block text-xs text-slate-400 mb-1">API Key (留空则读取后端环境变量 OPENAI_API_KEY)</label>
          <input type="password" value="${escapeHtml(cfg.api_key || '')}" placeholder="sk-..."
            oninput="updateActionConfig('api_key', this.value)"
            class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        </div>
      </div>
    `;
  }
  if (action.type === 'python') {
    return `
      <div class="text-xs font-mono text-amber-300/90 bg-amber-950/30 border border-amber-500/30 rounded-lg p-3 leading-relaxed">
        提示：上方模板渲染后的内容将作为 Python 代码执行。请将需要传递给下一步的数据赋值给变量 <code class="text-amber-200 font-bold">result</code>（支持 dict / list / str）。
      </div>
    `;
  }
  if (action.type === 'http') {
    return `
      <div class="grid grid-cols-12 gap-3">
        <div class="col-span-3">
          <label class="block text-xs text-slate-400 mb-1">Method</label>
          <select onchange="updateActionConfig('method', this.value)"
            class="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200">
            ${['GET', 'POST', 'PUT', 'DELETE'].map(m => `<option value="${m}" ${cfg.method === m ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
        <div class="col-span-9">
          <label class="block text-xs text-slate-400 mb-1">请求 URL</label>
          <input type="text" value="${escapeHtml(cfg.url || '')}" placeholder="https://example.com"
            oninput="updateActionConfig('url', this.value)"
            class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        </div>
        <div class="col-span-12">
          <label class="block text-xs text-slate-400 mb-1">Headers (JSON 格式)</label>
          <input type="text" value="${escapeHtml(cfg.headers || '{"Content-Type": "application/json"}')}"
            oninput="updateActionConfig('headers', this.value)"
            class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        </div>
      </div>
    `;
  }
  if (action.type === 'mysql') {
    return `
      <div class="space-y-2">
        <label class="block text-xs text-slate-400">SQLAlchemy MySQL 连接字符串</label>
        <input type="text" value="${escapeHtml(cfg.db_url || '')}" placeholder="mysql+pymysql://root:password@127.0.0.1:3306/mydb"
          oninput="updateActionConfig('db_url', this.value)"
          class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        <p class="text-[11px] font-mono text-slate-500">SELECT 查询结果将自动转为 JSON 数组输出；INSERT/UPDATE 将返回受影响行数。</p>
      </div>
    `;
  }
  if (action.type === 'excel') {
    return `
      <div class="space-y-2">
        <label class="block text-xs text-slate-400">导出文件名 (.xlsx)</label>
        <input type="text" value="${escapeHtml(cfg.filename || 'output_data.xlsx')}" placeholder="report.xlsx"
          oninput="updateActionConfig('filename', this.value)"
          class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-emerald-500 focus:outline-none" />
        <p class="text-[11px] font-mono text-slate-500">模板输出若为 JSON 数组（如 MySQL 查询结果或 Python 返回的 list），将自动展开为多列 Excel 表格。</p>
      </div>
    `;
  }
  return '';
}

// 编排状态更新辅助函数
function updateStepField(field, value) {
  const step = getActiveStep();
  if (step) {
    step[field] = value;
    renderStepList();
  }
}

function addInputParam() {
  const step = getActiveStep();
  step.inputs.push({ name: `param_${step.inputs.length + 1}`, label: '新参数', type: 'text', default: '' });
  renderEditPanel();
}

function updateInputParam(idx, key, val) {
  const step = getActiveStep();
  step.inputs[idx][key] = val;
  if (key === 'type') renderEditPanel();
}

function removeInputParam(idx) {
  const step = getActiveStep();
  step.inputs.splice(idx, 1);
  renderEditPanel();
}

function insertTemplateVar(varText) {
  const textarea = document.getElementById('template-editor');
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const text = textarea.value;
  textarea.value = text.substring(0, start) + varText + text.substring(end);
  updateStepField('template', textarea.value);
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = start + varText.length;
}

function changeActionType(newType) {
  const step = getActiveStep();
  step.action = { type: newType, config: {} };
  renderAll();
}

function updateActionConfig(key, val) {
  const step = getActiveStep();
  if (!step.action.config) step.action.config = {};
  step.action.config[key] = val;
}

// ==================== 执行模式渲染与 SSE 交互 ====================
function renderRunPanel() {
  const panel = document.getElementById('panel-run');
  const wf = getCurrentWf();
  const step = getActiveStep();
  if (!step) return;

  const stepIndex = wf.steps.findIndex(s => s.uid === step.uid);
  const meta = ACTION_META[step.action?.type || 'llm'];
  const savedState = runContext[step.uid] || {};
  const savedInputs = savedState.inputs || {};

  panel.innerHTML = `
    <div class="bg-[#0d1320] border border-slate-800 rounded-xl p-5 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-3">
        <div>
          <span class="text-xs font-mono text-cyan-400">STEP ${stepIndex + 1} OF ${wf.steps.length}</span>
          <h2 class="text-lg font-bold text-slate-100 mt-0.5">${escapeHtml(step.title)}</h2>
        </div>
        <span class="text-xs font-mono px-2.5 py-1 rounded border ${meta.badge}">${meta.label}</span>
      </div>

      <!-- 动态交互表单 -->
      <div id="run-inputs-form" class="space-y-4">
        ${step.inputs.length === 0
          ? `<div class="text-xs font-mono text-slate-400 bg-slate-950/60 p-3 rounded-lg border border-slate-800/80">此步骤无需额外输入参数，将直接渲染模板并执行。</div>`
          : step.inputs.map(inp => {
              const val = savedInputs[inp.name] !== undefined ? savedInputs[inp.name] : (inp.default || '');
              if (inp.type === 'textarea') {
                return `
                  <div>
                    <label class="block text-xs text-slate-300 mb-1.5">${escapeHtml(inp.label)} <span class="font-mono text-slate-500">(${escapeHtml(inp.name)})</span></label>
                    <textarea name="${escapeHtml(inp.name)}" rows="4"
                      class="w-full bg-slate-950 border border-slate-800 rounded-lg p-3 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none">${escapeHtml(val)}</textarea>
                  </div>
                `;
              }
              if (inp.type === 'select') {
                return `
                  <div>
                    <label class="block text-xs text-slate-300 mb-1.5">${escapeHtml(inp.label)} <span class="font-mono text-slate-500">(${escapeHtml(inp.name)})</span></label>
                    <select name="${escapeHtml(inp.name)}"
                      class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none">
                      ${(inp.options || []).map(opt => `<option value="${escapeHtml(opt)}" ${val === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>`).join('')}
                    </select>
                  </div>
                `;
              }
              return `
                <div>
                  <label class="block text-xs text-slate-300 mb-1.5">${escapeHtml(inp.label)} <span class="font-mono text-slate-500">(${escapeHtml(inp.name)})</span></label>
                  <input type="text" name="${escapeHtml(inp.name)}" value="${escapeHtml(val)}"
                    class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none" />
                </div>
              `;
            }).join('')
        }
      </div>

      <!-- 执行控制栏 -->
      <div class="pt-2 flex items-center justify-between">
        <button id="btn-exec-step" onclick="executeCurrentStep()"
          class="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-mono font-bold text-xs rounded-lg shadow-lg shadow-emerald-950/50 transition flex items-center gap-2">
          <span>▶</span> 执行当前步骤
        </button>

        ${stepIndex < wf.steps.length - 1
          ? `<button onclick="goToNextStep()" class="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-xs rounded-lg border border-slate-700 transition">
              下一步 (${escapeHtml(wf.steps[stepIndex + 1].title)}) →
            </button>`
          : `<span class="text-xs font-mono text-emerald-400">★ 已到达流水线终点</span>`
        }
      </div>
    </div>

    <!-- 实时流式反馈终端 -->
    <div class="bg-[#070a10] border border-slate-800 rounded-xl overflow-hidden">
      <div class="bg-slate-900/90 px-4 py-2 border-b border-slate-800 flex items-center justify-between">
        <span class="text-xs font-mono text-slate-400">STDOUT // 实时执行反馈终端</span>
        <span id="exec-status-badge" class="text-[11px] font-mono text-slate-500">
          ${savedState.status === 'done' ? '● 执行完成' : '○ 等待执行'}
        </span>
      </div>

      <!-- 折叠的渲染后指令预览 -->
      <details class="border-b border-slate-800/70 bg-slate-950/50">
        <summary class="px-4 py-2 text-[11px] font-mono text-slate-500 cursor-pointer hover:text-slate-300">
          查看模板渲染后的实际 Payload / 指令
        </summary>
        <pre id="rendered-preview" class="px-4 py-3 text-xs font-mono text-slate-400 whitespace-pre-wrap break-all border-t border-slate-800/50">${escapeHtml(savedState.rendered || '尚未执行')}</pre>
      </details>

      <!-- 主输出区 -->
      <pre id="terminal-output" class="p-4 font-mono text-xs text-emerald-300 whitespace-pre-wrap break-words min-h-[180px] max-h-[420px] overflow-y-auto leading-relaxed">${escapeHtml(savedState.output || '点击上方「执行当前步骤」开始运行...')}</pre>
    </div>
  `;
}

async function executeCurrentStep() {
  const wf = getCurrentWf();
  const step = getActiveStep();
  const btn = document.getElementById('btn-exec-step');
  const termEl = document.getElementById('terminal-output');
  const renderedEl = document.getElementById('rendered-preview');
  const badgeEl = document.getElementById('exec-status-badge');

  // 收集当前步骤表单输入
  const inputs = {};
  document.querySelectorAll('#run-inputs-form [name]').forEach(el => {
    inputs[el.name] = el.value;
  });

  // 组装上游所有步骤的上下文 { node_xxx: { output: "..." } }
  const contextPayload = {};
  for (const s of wf.steps) {
    if (runContext[s.uid]?.output !== undefined) {
      contextPayload[s.uid] = { output: runContext[s.uid].output };
    }
  }

  btn.disabled = true;
  btn.innerText = '⏳ 正在执行...';
  termEl.innerText = '';
  termEl.className = 'p-4 font-mono text-xs text-emerald-300 whitespace-pre-wrap break-words min-h-[180px] max-h-[420px] overflow-y-auto leading-relaxed';
  badgeEl.innerText = '● 运行中...';
  badgeEl.className = 'text-[11px] font-mono text-cyan-400 animate-pulse';

  try {
    const response = await fetch('/api/execute_step', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step, inputs, context: contextPayload })
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let streamedOutput = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = JSON.parse(line.slice(6));

        if (payload.type === 'rendered') {
          renderedEl.innerText = payload.data;
          runContext[step.uid] = { ...(runContext[step.uid] || {}), inputs, rendered: payload.data };
        } else if (payload.type === 'chunk') {
          streamedOutput += payload.data;
          termEl.innerText = streamedOutput;
          termEl.scrollTop = termEl.scrollHeight;
        } else if (payload.type === 'done') {
          termEl.innerText = payload.data;
          runContext[step.uid] = {
            inputs,
            rendered: renderedEl.innerText,
            output: payload.data,
            status: 'done'
          };
          badgeEl.innerText = '✓ 执行成功';
          badgeEl.className = 'text-[11px] font-mono text-emerald-400';

          // 若为 Excel 导出，自动附加可点击下载按钮
          if (step.action?.type === 'excel') {
            try {
              const info = JSON.parse(payload.data);
              if (info.url) {
                termEl.innerHTML += `\n\n<a href="${info.url}" target="_blank" class="inline-block mt-2 px-3 py-1.5 bg-emerald-500 text-slate-950 font-bold rounded hover:bg-emerald-400">⬇ 点击下载 ${escapeHtml(info.file)}</a>`;
              }
            } catch (_) {}
          }
        } else if (payload.type === 'error') {
          termEl.innerText = payload.data;
          termEl.classList.replace('text-emerald-300', 'text-rose-400');
          runContext[step.uid] = { inputs, rendered: renderedEl.innerText, output: payload.data, status: 'error' };
          badgeEl.innerText = '✗ 执行出错';
          badgeEl.className = 'text-[11px] font-mono text-rose-400';
        }
      }
    }
  } catch (err) {
    termEl.innerText = `网络或服务连接失败: ${err.message}`;
    termEl.classList.replace('text-emerald-300', 'text-rose-400');
  } finally {
    btn.disabled = false;
    btn.innerText = '▶ 重新执行当前步骤';
    renderStepList();
  }
}

function goToNextStep() {
  const wf = getCurrentWf();
  const idx = wf.steps.findIndex(s => s.uid === activeStepUid);
  if (idx >= 0 && idx < wf.steps.length - 1) {
    activeStepUid = wf.steps[idx + 1].uid;
    renderAll();
  }
}

async function saveWorkflowsToServer() {
  const statusEl = document.getElementById('save-status');
  statusEl.innerText = '保存中...';
  try {
    await fetch('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(workflows)
    });
    statusEl.innerText = '已保存 ✓';
  } catch (err) {
    statusEl.innerText = '保存失败 ✗';
    console.error(err);
  }
  setTimeout(() => {
    statusEl.innerText = '保存工作流';
  }, 1500);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
