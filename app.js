(() => {
  'use strict';

  const STORAGE_KEYS = {
    connections: 'devgate_connections',
    skills: 'devgate_skills',
    chats: 'devgate_chats',
    activeChatId: 'devgate_active_chat_id',
  };

  const DEFAULT_CONNECTIONS = {
    openrouter: {
      apiKey: '',
      model: 'deepseek/deepseek-chat',
      customModel: '',
      verified: false,
    },
    github: {
      token: '',
      username: '',
      oauthClientId: '',
      oauthRedirectUrl: '',
      oauthProxyUrl: '',
    },
    vercel: {
      token: '',
      teamId: '',
      username: '',
    },
    webhook: {
      name: '',
      url: '',
      token: '',
      method: 'POST',
    },
  };

  const EXT_BY_LANG = {
    html: 'html',
    htm: 'html',
    css: 'css',
    js: 'js',
    javascript: 'js',
    ts: 'ts',
    typescript: 'ts',
    jsx: 'jsx',
    tsx: 'tsx',
    json: 'json',
    py: 'py',
    python: 'py',
    md: 'md',
    markdown: 'md',
    sh: 'sh',
    bash: 'sh',
    sql: 'sql',
    yml: 'yml',
    yaml: 'yaml',
    xml: 'xml',
    svg: 'svg',
    csv: 'csv',
    txt: 'txt',
  };

  // --- Utilities ---

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(String(str));
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function decodeBase64Utf8(b64) {
    const clean = String(b64).replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function parseGitHubUrl(rawUrl) {
    try {
      const url = new URL(rawUrl.trim());
      if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
        return null;
      }
      const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
      if (parts.length < 2) return null;
      const owner = parts[0];
      const repo = parts[1].replace(/\.git$/i, '');
      if (!owner || !repo) return null;

      let type = 'repo';
      let branch = '';
      let subpath = '';

      if (parts.length >= 4 && (parts[2] === 'tree' || parts[2] === 'blob')) {
        type = parts[2];
        branch = parts[3] || '';
        subpath = parts.slice(4).join('/');
      }
      return { owner, repo, type, branch, subpath };
    } catch {
      return null;
    }
  }

  function extractUrls(text) {
    const matches = String(text).match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
    const unique = [];
    for (const raw of matches) {
      const cleaned = raw.replace(/[.,;!?]+$/, '');
      if (!unique.includes(cleaned)) unique.push(cleaned);
    }
    return unique.slice(0, 4);
  }

  function formatTime(ts) {
    try {
      return new Intl.DateTimeFormat('ar', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(ts));
    } catch {
      return '';
    }
  }

  function safeUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      // invalid url
    }
    return '';
  }

  function parseAssistantResponse(rawText) {
    const text = String(rawText || '');
    const actionRegex = /```action(?:-request)?\s*\n([\s\S]*?)```/i;
    const match = text.match(actionRegex);
    let actionRequest = null;
    let displayText = text;

    if (match) {
      try {
        const parsed = JSON.parse(match[1].trim());
        if (parsed && typeof parsed === 'object') {
          const files = Array.isArray(parsed.files)
            ? parsed.files
                .filter((f) => f && f.path)
                .map((f) => ({
                  path: String(f.path).replace(/^\/+/, ''),
                  content: typeof f.content === 'string' ? f.content : JSON.stringify(f.content ?? '', null, 2),
                }))
            : parsed.path
              ? [{ path: String(parsed.path).replace(/^\/+/, ''), content: String(parsed.content ?? '') }]
              : [];

          actionRequest = {
            id: uid('act'),
            service: String(parsed.service || 'github').toLowerCase(),
            actionType: String(parsed.actionType || 'push_files'),
            title: String(parsed.title || 'طلب تنفيذ مهمة'),
            target: parsed.target && typeof parsed.target === 'object' ? parsed.target : {},
            files,
            payload: parsed.payload !== undefined ? parsed.payload : undefined,
            status: 'pending',
            resultUrl: '',
            resultMessage: '',
          };
          displayText = text.replace(match[0], '').trim();
        }
      } catch {
        // Leave raw text intact if JSON is malformed
      }
    }

    return { displayText, actionRequest };
  }

  // --- Persistence ---

  function loadConnections() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.connections) || 'null');
      if (!saved || typeof saved !== 'object') return deepClone(DEFAULT_CONNECTIONS);
      return {
        openrouter: { ...DEFAULT_CONNECTIONS.openrouter, ...(saved.openrouter || {}) },
        github: { ...DEFAULT_CONNECTIONS.github, ...(saved.github || {}) },
        vercel: { ...DEFAULT_CONNECTIONS.vercel, ...(saved.vercel || {}) },
        webhook: { ...DEFAULT_CONNECTIONS.webhook, ...(saved.webhook || {}) },
      };
    } catch {
      return deepClone(DEFAULT_CONNECTIONS);
    }
  }

  function saveConnections(conn) {
    localStorage.setItem(STORAGE_KEYS.connections, JSON.stringify(conn));
  }

  function loadSkills() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.skills) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveSkills(skills) {
    localStorage.setItem(STORAGE_KEYS.skills, JSON.stringify(skills));
  }

  function loadChats() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.chats) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveChats(chats) {
    localStorage.setItem(STORAGE_KEYS.chats, JSON.stringify(chats));
  }

  // --- App State ---

  const state = {
    connections: loadConnections(),
    skills: loadSkills(),
    chats: loadChats(),
    activeChatId: localStorage.getItem(STORAGE_KEYS.activeChatId) || '',
    pendingAttachments: [],
    isSending: false,
  };

  function ensureActiveChat() {
    if (!state.chats.length) {
      const initial = createChatObject();
      state.chats = [initial];
      state.activeChatId = initial.id;
      persistChats();
      return initial;
    }
    const found = state.chats.find((c) => c.id === state.activeChatId);
    if (found) return found;
    state.activeChatId = state.chats[0].id;
    localStorage.setItem(STORAGE_KEYS.activeChatId, state.activeChatId);
    return state.chats[0];
  }

  function createChatObject() {
    return {
      id: uid('chat'),
      title: 'محادثة جديدة',
      updatedAt: Date.now(),
      messages: [],
    };
  }

  function getActiveChat() {
    return ensureActiveChat();
  }

  function persistChats() {
    saveChats(state.chats);
    localStorage.setItem(STORAGE_KEYS.activeChatId, state.activeChatId);
  }

  function getActiveModelName() {
    const { model, customModel } = state.connections.openrouter;
    if (model === 'custom' && customModel.trim()) {
      return customModel.trim();
    }
    return model || 'deepseek/deepseek-chat';
  }

  // --- DOM Elements ---

  const el = {
    sidebar: document.getElementById('sidebar'),
    sidebarBackdrop: document.getElementById('sidebar-backdrop'),
    sidebarToggleBtn: document.getElementById('sidebar-toggle-btn'),
    chatHistoryList: document.getElementById('chat-history-list'),
    newChatTopBtn: document.getElementById('new-chat-top-btn'),
    newChatSidebarBtn: document.getElementById('new-chat-sidebar-btn'),
    openConnectionsBtn: document.getElementById('open-connections-btn'),
    connectionStatusDot: document.getElementById('connection-status-dot'),
    activeModelLabel: document.getElementById('active-model-label'),
    connectedServicesSummary: document.getElementById('connected-services-summary'),

    skillsBar: document.getElementById('skills-bar'),
    skillsBarSummary: document.getElementById('skills-bar-summary'),
    manageSkillsBtn: document.getElementById('manage-skills-btn'),

    messagesContainer: document.getElementById('messages-container'),
    attachmentsPreview: document.getElementById('attachments-preview'),

    chatForm: document.getElementById('chat-form'),
    chatInput: document.getElementById('chat-input'),
    sendBtn: document.getElementById('send-btn'),
    plusMenuBtn: document.getElementById('plus-menu-btn'),
    plusPopupMenu: document.getElementById('plus-popup-menu'),
    menuUploadFileBtn: document.getElementById('menu-upload-file-btn'),
    menuImportSkillsBtn: document.getElementById('menu-import-skills-btn'),
    filePickerInput: document.getElementById('file-picker-input'),

    connectionsModal: document.getElementById('connections-modal'),
    orApiKey: document.getElementById('or-api-key'),
    orModelSelect: document.getElementById('or-model-select'),
    orCustomModelWrap: document.getElementById('or-custom-model-wrap'),
    orCustomModel: document.getElementById('or-custom-model'),
    saveOpenRouterBtn: document.getElementById('save-openrouter-btn'),
    openrouterStatus: document.getElementById('openrouter-status'),

    ghToken: document.getElementById('gh-token'),
    verifyGithubBtn: document.getElementById('verify-github-btn'),
    githubStatus: document.getElementById('github-status'),
    toggleGhOauthBtn: document.getElementById('toggle-gh-oauth-btn'),
    ghOauthPanel: document.getElementById('gh-oauth-panel'),
    ghOauthClientId: document.getElementById('gh-oauth-client-id'),
    ghOauthRedirectUrl: document.getElementById('gh-oauth-redirect-url'),
    ghOauthProxyUrl: document.getElementById('gh-oauth-proxy-url'),
    startGhOauthBtn: document.getElementById('start-gh-oauth-btn'),

    vcToken: document.getElementById('vc-token'),
    vcTeamId: document.getElementById('vc-team-id'),
    verifyVercelBtn: document.getElementById('verify-vercel-btn'),
    vercelStatus: document.getElementById('vercel-status'),

    whName: document.getElementById('wh-name'),
    whMethod: document.getElementById('wh-method'),
    whUrl: document.getElementById('wh-url'),
    whToken: document.getElementById('wh-token'),
    saveWebhookBtn: document.getElementById('save-webhook-btn'),
    webhookStatus: document.getElementById('webhook-status'),

    disconnectAllBtn: document.getElementById('disconnect-all-btn'),

    skillsImportModal: document.getElementById('skills-import-modal'),
    skillsImportForm: document.getElementById('skills-import-form'),
    skillRepoUrl: document.getElementById('skill-repo-url'),
    skillsImportFeedback: document.getElementById('skills-import-feedback'),
    importSkillSubmitBtn: document.getElementById('import-skill-submit-btn'),

    skillsManageModal: document.getElementById('skills-manage-modal'),
    skillsManageList: document.getElementById('skills-manage-list'),
    openImportFromManageBtn: document.getElementById('open-import-from-manage-btn'),

    toast: document.getElementById('toast'),
  };

  let toastTimer = null;

  function showToast(message, type = 'info') {
    el.toast.textContent = message;
    el.toast.className = `toast ${type}`;
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3400);
  }

  // --- Modal & Sidebar Controls ---

  function openModal(modalEl) {
    modalEl.hidden = false;
    const firstInput = modalEl.querySelector('input, select, button:not(.modal-close-btn)');
    if (firstInput) firstInput.focus();
  }

  function closeModal(modalId) {
    const modalEl = document.getElementById(modalId);
    if (modalEl) modalEl.hidden = true;
  }

  function closePlusMenu() {
    el.plusPopupMenu.hidden = true;
    el.plusMenuBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleSidebar(forceOpen) {
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !el.sidebar.classList.contains('open');
    el.sidebar.classList.toggle('open', shouldOpen);
    el.sidebarBackdrop.hidden = !shouldOpen;
  }

  // --- Render Functions ---

  function renderTopbarStatus() {
    el.activeModelLabel.textContent = getActiveModelName();
    const parts = [];
    if (state.connections.openrouter.apiKey) parts.push('OpenRouter');
    if (state.connections.github.token) {
      parts.push(state.connections.github.username ? `GitHub (@${state.connections.github.username})` : 'GitHub');
    }
    if (state.connections.vercel.token) {
      parts.push(state.connections.vercel.username ? `Vercel (@${state.connections.vercel.username})` : 'Vercel');
    }
    if (state.connections.webhook.url) {
      parts.push(state.connections.webhook.name || 'Webhook');
    }

    if (parts.length > 0) {
      el.connectedServicesSummary.textContent = `متصل: ${parts.join(' · ')}`;
      el.connectionStatusDot.hidden = false;
      el.connectionStatusDot.classList.add('connected');
    } else {
      el.connectedServicesSummary.textContent = 'غير متصل بعد';
      el.connectionStatusDot.hidden = true;
      el.connectionStatusDot.classList.remove('connected');
    }
  }

  function renderConnectionsForm() {
    const { openrouter, github, vercel, webhook } = state.connections;

    el.orApiKey.value = openrouter.apiKey;
    const presetModels = ['deepseek/deepseek-chat', 'openai/gpt-4o-mini', 'google/gemini-2.5-flash'];
    if (presetModels.includes(openrouter.model)) {
      el.orModelSelect.value = openrouter.model;
      el.orCustomModelWrap.hidden = true;
    } else {
      el.orModelSelect.value = 'custom';
      el.orCustomModelWrap.hidden = false;
    }
    el.orCustomModel.value = openrouter.customModel || (!presetModels.includes(openrouter.model) ? openrouter.model : '');

    setConnStatus(
      el.openrouterStatus,
      Boolean(openrouter.apiKey),
      openrouter.apiKey ? 'متصل ومحفوظ محلياً' : 'غير متصل'
    );

    el.ghToken.value = github.token;
    el.ghOauthClientId.value = github.oauthClientId;
    el.ghOauthRedirectUrl.value = github.oauthRedirectUrl || window.location.origin + window.location.pathname;
    el.ghOauthProxyUrl.value = github.oauthProxyUrl;
    setConnStatus(
      el.githubStatus,
      Boolean(github.token),
      github.token ? (github.username ? `متصل: @${github.username}` : 'محفوظ (بحاجة للتحقق)') : 'غير متصل'
    );

    el.vcToken.value = vercel.token;
    el.vcTeamId.value = vercel.teamId;
    setConnStatus(
      el.vercelStatus,
      Boolean(vercel.token),
      vercel.token ? (vercel.username ? `متصل: @${vercel.username}` : 'محفوظ (بحاجة للتحقق)') : 'غير متصل'
    );

    el.whName.value = webhook.name;
    el.whMethod.value = webhook.method || 'POST';
    el.whUrl.value = webhook.url;
    el.whToken.value = webhook.token;
    setConnStatus(
      el.webhookStatus,
      Boolean(webhook.url),
      webhook.url ? `مهيأ: ${webhook.name || 'Webhook'}` : 'غير مهيأ'
    );
  }

  function setConnStatus(node, isConnected, label) {
    node.classList.toggle('connected', isConnected);
    const dot = node.querySelector('.status-dot');
    const text = node.querySelector('span:last-child');
    if (dot) dot.classList.toggle('connected', isConnected);
    if (text) text.textContent = label;
  }

  function renderSkillsBar() {
    if (!state.skills.length) {
      el.skillsBar.hidden = true;
      return;
    }
    el.skillsBar.hidden = false;
    const active = state.skills.filter((s) => s.enabled);
    if (active.length) {
      el.skillsBarSummary.textContent = `${active.map((s) => s.label).join(' · ')} (${active.length}/${state.skills.length})`;
    } else {
      el.skillsBarSummary.textContent = `كل السكلات معطلة (${state.skills.length})`;
    }
  }

  function renderSkillsManageList() {
    el.skillsManageList.innerHTML = '';
    if (!state.skills.length) {
      const empty = document.createElement('p');
      empty.className = 'inline-feedback';
      empty.textContent = 'لم يتم استيراد أي مستودع سكلات بعد.';
      el.skillsManageList.appendChild(empty);
      return;
    }

    for (const skill of state.skills) {
      const item = document.createElement('div');
      item.className = 'skill-item';

      const info = document.createElement('div');
      info.className = 'skill-item-info';

      const name = document.createElement('div');
      name.className = 'skill-item-name mono';
      name.textContent = skill.label;

      const files = document.createElement('div');
      files.className = 'skill-item-files';
      files.textContent = `${skill.files.length} ملفات (${skill.files.map((f) => f.path).join(' · ')})`;

      info.appendChild(name);
      info.appendChild(files);

      const actions = document.createElement('div');
      actions.className = 'skill-item-actions';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = `btn btn-sm ${skill.enabled ? 'btn-primary' : 'btn-secondary'}`;
      toggleBtn.textContent = skill.enabled ? 'مفعّل' : 'معطّل';
      toggleBtn.addEventListener('click', () => {
        skill.enabled = !skill.enabled;
        saveSkills(state.skills);
        renderSkillsBar();
        renderSkillsManageList();
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-sm btn-danger';
      removeBtn.textContent = 'حذف';
      removeBtn.addEventListener('click', () => {
        state.skills = state.skills.filter((s) => s.id !== skill.id);
        saveSkills(state.skills);
        renderSkillsBar();
        renderSkillsManageList();
      });

      actions.appendChild(toggleBtn);
      actions.appendChild(removeBtn);

      item.appendChild(info);
      item.appendChild(actions);
      el.skillsManageList.appendChild(item);
    }
  }

  function renderSidebarChats() {
    el.chatHistoryList.innerHTML = '';
    const sorted = [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt);

    for (const chat of sorted) {
      const row = document.createElement('div');
      row.className = `chat-history-item${chat.id === state.activeChatId ? ' active' : ''}`;
      row.setAttribute('role', 'button');
      row.tabIndex = 0;

      const main = document.createElement('div');
      main.className = 'chat-item-main';

      const title = document.createElement('span');
      title.className = 'chat-item-title';
      title.textContent = chat.title || 'محادثة جديدة';

      const meta = document.createElement('span');
      meta.className = 'chat-item-meta';
      meta.textContent = `${chat.messages.length} رسائل · ${formatTime(chat.updatedAt)}`;

      main.appendChild(title);
      main.appendChild(meta);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chat-item-delete';
      delBtn.title = 'حذف المحادثة';
      delBtn.setAttribute('aria-label', 'حذف المحادثة');
      delBtn.textContent = '×';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteChat(chat.id);
      });

      row.appendChild(main);
      row.appendChild(delBtn);

      row.addEventListener('click', () => {
        state.activeChatId = chat.id;
        persistChats();
        renderAll();
        toggleSidebar(false);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          row.click();
        }
      });

      el.chatHistoryList.appendChild(row);
    }
  }

  function renderAttachmentsPreview() {
    el.attachmentsPreview.innerHTML = '';
    if (!state.pendingAttachments.length) {
      el.attachmentsPreview.hidden = true;
      return;
    }
    el.attachmentsPreview.hidden = false;

    state.pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement('div');
      chip.className = 'preview-chip';

      if (att.kind === 'image') {
        const img = document.createElement('img');
        img.src = att.dataUrl;
        img.alt = att.name;
        chip.appendChild(img);
      }

      const name = document.createElement('span');
      name.className = 'mono';
      name.textContent = att.name;
      chip.appendChild(name);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'preview-chip-remove';
      removeBtn.setAttribute('aria-label', `إزالة ${att.name}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        state.pendingAttachments.splice(idx, 1);
        renderAttachmentsPreview();
      });

      chip.appendChild(removeBtn);
      el.attachmentsPreview.appendChild(chip);
    });
  }

  function renderMessages() {
    const chat = getActiveChat();
    el.messagesContainer.innerHTML = '';

    if (!chat.messages.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = `
        <h1 class="empty-title">مرحباً بك في بوابة المطور</h1>
        <p class="empty-subtitle">
          تحدّث مع نماذج OpenRouter، أرفق صوراً أو ملفات، استورد سكلات GitHub، واطلب إنشاء مستودعات أو نشر مواقع على Vercel مع موافقتك المباشرة.
        </p>
        <div class="starter-grid">
          <button type="button" class="starter-btn" data-prompt="أنشئ لي مستودع GitHub جديد باسم my-landing-page وأرفع بداخله ملف index.html و styles.css بتصميم عربي أنيق.">
            إنشاء مستودع GitHub ورفع عدة ملفات دفعة واحدة
          </button>
          <button type="button" class="starter-btn" data-prompt="صمّم صفحة ويب بسيطة من ملفين index.html و app.js وجهّزها للنشر المباشر على Vercel.">
            بناء ونشر موقع ثابت مباشرة إلى Vercel
          </button>
          <button type="button" class="starter-btn" data-prompt="أرسل ملخصاً تقنياً بصيغة JSON إلى رابط الـ Webhook المربوط لدي.">
            إرسال بيانات عبر Webhook أو موقع خارجي
          </button>
        </div>
      `;
      empty.querySelectorAll('.starter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          el.chatInput.value = btn.getAttribute('data-prompt') || '';
          autoResizeTextarea();
          el.chatInput.focus();
        });
      });
      el.messagesContainer.appendChild(empty);
      return;
    }

    for (const msg of chat.messages) {
      el.messagesContainer.appendChild(buildMessageElement(msg));
    }

    el.messagesContainer.scrollTop = el.messagesContainer.scrollHeight;
  }

  function buildMessageElement(msg) {
    const row = document.createElement('article');
    row.className = `message-row ${msg.role}`;

    const meta = document.createElement('div');
    meta.className = 'message-meta';

    const roleSpan = document.createElement('span');
    roleSpan.className = 'message-role';
    roleSpan.textContent = msg.role === 'user' ? 'أنت' : 'المساعد الذكي';

    const sep = document.createElement('span');
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTime(msg.timestamp);

    meta.appendChild(roleSpan);
    meta.appendChild(sep);
    meta.appendChild(timeSpan);

    if (msg.model) {
      const sep2 = document.createElement('span');
      sep2.setAttribute('aria-hidden', 'true');
      sep2.textContent = '·';
      const modelSpan = document.createElement('span');
      modelSpan.className = 'mono';
      modelSpan.textContent = msg.model;
      meta.appendChild(sep2);
      meta.appendChild(modelSpan);
    }

    const card = document.createElement('div');
    card.className = 'message-card';

    if (Array.isArray(msg.attachments) && msg.attachments.length) {
      const attWrap = document.createElement('div');
      attWrap.className = 'message-attachments';
      for (const att of msg.attachments) {
        if (att.kind === 'image' && att.dataUrl) {
          const img = document.createElement('img');
          img.className = 'attachment-thumb';
          img.src = att.dataUrl;
          img.alt = att.name;
          attWrap.appendChild(img);
        } else {
          const tag = document.createElement('span');
          tag.className = 'attachment-file-tag mono';
          tag.textContent = att.name;
          attWrap.appendChild(tag);
        }
      }
      card.appendChild(attWrap);
    }

    if (msg.content) {
      card.appendChild(renderRichContent(msg.content));
    }

    if (msg.actionRequest) {
      card.appendChild(buildActionCard(msg));
    }

    row.appendChild(meta);
    row.appendChild(card);
    return row;
  }

  function renderRichContent(text) {
    const container = document.createElement('div');
    container.className = 'message-text';

    const fenceRegex = /```([a-zA-Z0-9_.-]*)(?::([^\n]+))?\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match;

    while ((match = fenceRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        const prose = text.slice(lastIndex, match.index).trim();
        if (prose) container.appendChild(renderProseBlock(prose));
      }

      const lang = (match[1] || 'txt').trim();
      const explicitName = (match[2] || '').trim();
      const code = match[3].replace(/\n$/, '');
      container.appendChild(buildCodeBlock(lang, explicitName, code));

      lastIndex = fenceRegex.lastIndex;
    }

    if (lastIndex < text.length) {
      const remaining = text.slice(lastIndex).trim();
      if (remaining) container.appendChild(renderProseBlock(remaining));
    }

    return container;
  }

  function renderProseBlock(prose) {
    const frag = document.createDocumentFragment();
    const paragraphs = prose.split(/\n{2,}/);
    for (const para of paragraphs) {
      const p = document.createElement('p');
      let html = escapeHtml(para);
      html = html.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
      html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      html = html.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
        const clean = safeUrl(url);
        return clean
          ? `<a href="${escapeHtml(clean)}" target="_blank" rel="noopener noreferrer">${escapeHtml(clean)}</a>`
          : escapeHtml(url);
      });
      html = html.replace(/\n/g, '<br />');
      p.innerHTML = html;
      frag.appendChild(p);
    }
    return frag;
  }

  function buildCodeBlock(lang, explicitName, code) {
    const wrap = document.createElement('div');
    wrap.className = 'code-block-wrap';

    const header = document.createElement('div');
    header.className = 'code-block-header';

    const label = document.createElement('span');
    label.className = 'code-lang';
    label.textContent = explicitName || lang || 'text';

    const actions = document.createElement('div');
    actions.className = 'code-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost btn-sm';
    copyBtn.textContent = 'نسخ';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code);
        copyBtn.textContent = 'تم النسخ';
        setTimeout(() => {
          copyBtn.textContent = 'نسخ';
        }, 1600);
      } catch {
        showToast('تعذر النسخ التلقائي من المتصفح.', 'error');
      }
    });

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn btn-ghost btn-sm';
    downloadBtn.textContent = 'تحميل ملف';
    downloadBtn.addEventListener('click', () => {
      const ext = EXT_BY_LANG[lang.toLowerCase()] || 'txt';
      const filename = explicitName || `snippet.${ext}`;
      const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    actions.appendChild(copyBtn);
    actions.appendChild(downloadBtn);
    header.appendChild(label);
    header.appendChild(actions);

    const pre = document.createElement('pre');
    pre.className = 'code-block-pre';
    const codeEl = document.createElement('code');
    codeEl.textContent = code;
    pre.appendChild(codeEl);

    wrap.appendChild(header);
    wrap.appendChild(pre);
    return wrap;
  }

  function buildActionCard(msg) {
    const action = msg.actionRequest;
    const card = document.createElement('div');
    card.className = 'action-card';

    const head = document.createElement('div');
    head.className = 'action-card-head';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'action-card-title-group';

    const kicker = document.createElement('span');
    kicker.className = 'action-card-kicker';
    const serviceLabel =
      action.service === 'vercel'
        ? 'طلب إذن · Vercel'
        : action.service === 'webhook'
          ? 'طلب إذن · Webhook مخصص'
          : 'طلب إذن · GitHub';
    kicker.textContent = serviceLabel;

    const title = document.createElement('span');
    title.className = 'action-card-title';
    title.textContent = action.title;

    titleGroup.appendChild(kicker);
    titleGroup.appendChild(title);

    const targetMeta = document.createElement('div');
    targetMeta.className = 'action-card-target mono';
    targetMeta.textContent = describeActionTarget(action);

    head.appendChild(titleGroup);
    head.appendChild(targetMeta);
    card.appendChild(head);

    // Body: unified preview of files or payload
    const body = document.createElement('div');
    body.className = 'action-card-body';

    if (action.files && action.files.length) {
      let selectedIndex = 0;
      const tabs = document.createElement('div');
      tabs.className = 'action-file-tabs';

      const pre = document.createElement('pre');
      pre.className = 'action-preview-pre';
      pre.textContent = action.files[0].content || '';

      action.files.forEach((f, idx) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = `action-file-tab${idx === 0 ? ' active' : ''}`;
        tab.textContent = f.path;
        tab.addEventListener('click', () => {
          selectedIndex = idx;
          tabs.querySelectorAll('.action-file-tab').forEach((t, i) => {
            t.classList.toggle('active', i === selectedIndex);
          });
          pre.textContent = action.files[selectedIndex].content || '';
        });
        tabs.appendChild(tab);
      });

      body.appendChild(tabs);
      body.appendChild(pre);
    } else if (action.payload !== undefined) {
      const pre = document.createElement('pre');
      pre.className = 'action-preview-pre';
      pre.textContent = typeof action.payload === 'string' ? action.payload : JSON.stringify(action.payload, null, 2);
      body.appendChild(pre);
    } else {
      const info = document.createElement('p');
      info.className = 'inline-feedback';
      info.textContent = `العملية المطلوبة: ${action.actionType}`;
      body.appendChild(info);
    }

    card.appendChild(body);

    // Footer: Approve / Cancel or result
    const footer = document.createElement('div');
    footer.className = 'action-card-footer';

    const resultBox = document.createElement('div');
    resultBox.className = 'action-result';

    if (action.status === 'completed') {
      resultBox.classList.add('success');
      resultBox.textContent = action.resultMessage || 'تم التنفيذ بنجاح.';
      if (action.resultUrl && safeUrl(action.resultUrl)) {
        resultBox.appendChild(document.createElement('br'));
        const link = document.createElement('a');
        link.href = safeUrl(action.resultUrl);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = action.resultUrl;
        resultBox.appendChild(link);
      }
      footer.appendChild(resultBox);
    } else if (action.status === 'cancelled') {
      resultBox.classList.add('cancelled');
      resultBox.textContent = 'تم إلغاء تنفيذ العملية.';
      footer.appendChild(resultBox);
    } else {
      if (action.status === 'error' && action.resultMessage) {
        resultBox.classList.add('error');
        resultBox.textContent = action.resultMessage;
      } else if (action.status === 'running') {
        resultBox.textContent = action.resultMessage || 'جارٍ التنفيذ مباشرة من متصفحك...';
      } else {
        resultBox.textContent = action.files.length
          ? `سيتم تنفيذ العملية على ${action.files.length} ملفات دفعة واحدة.`
          : 'بانتظار موافقتك للتنفيذ.';
      }

      const btns = document.createElement('div');
      btns.className = 'action-card-buttons';

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'btn btn-primary btn-sm';
      approveBtn.textContent = action.status === 'error' ? 'إعادة المحاولة' : 'موافقة وتنفيذ';
      approveBtn.disabled = action.status === 'running';
      approveBtn.addEventListener('click', () => executeApprovedAction(msg));

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-secondary btn-sm';
      cancelBtn.textContent = 'إلغاء';
      cancelBtn.disabled = action.status === 'running';
      cancelBtn.addEventListener('click', () => {
        action.status = 'cancelled';
        persistChats();
        renderMessages();
      });

      btns.appendChild(approveBtn);
      btns.appendChild(cancelBtn);
      footer.appendChild(resultBox);
      footer.appendChild(btns);
    }

    card.appendChild(footer);
    return card;
  }

  function describeActionTarget(action) {
    const t = action.target || {};
    if (action.service === 'github') {
      const owner = t.owner || state.connections.github.username || 'user';
      const repo = t.repo || 'repository';
      const count = action.files?.length ? ` · ${action.files.length} files` : '';
      return `${owner}/${repo}${count}`;
    }
    if (action.service === 'vercel') {
      const name = t.projectName || t.name || 'vercel-site';
      const count = action.files?.length ? ` · ${action.files.length} files` : '';
      return `${name}${count}`;
    }
    return t.url || state.connections.webhook.url || 'custom-webhook';
  }

  function renderAll() {
    renderTopbarStatus();
    renderConnectionsForm();
    renderSkillsBar();
    renderSidebarChats();
    renderAttachmentsPreview();
    renderMessages();
  }

  // --- API Integrations ---

  async function verifyGitHubToken(token) {
    const res = await fetch('https://api.github.com/user', {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `خطأ GitHub (${res.status})`);
    }
    return res.json();
  }

  async function verifyVercelToken(token, teamId) {
    const url = teamId
      ? `https://api.vercel.com/v2/user?teamId=${encodeURIComponent(teamId)}`
      : 'https://api.vercel.com/v2/user';
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error?.message || `خطأ Vercel (${res.status})`);
    }
    return res.json();
  }

  async function fetchGitHubJson(apiUrl) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (state.connections.github.token) {
      headers.Authorization = `Bearer ${state.connections.github.token}`;
    }
    const res = await fetch(apiUrl, { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `GitHub HTTP ${res.status}`);
    }
    return res.json();
  }

  async function importSkillsFromGitHubUrl(rawUrl) {
    const parsed = parseGitHubUrl(rawUrl);
    if (!parsed) {
      throw new Error('الرابط غير صالح. استخدم رابط مستودع مثل https://github.com/owner/repo');
    }

    const { owner, repo, branch, subpath, type } = parsed;
    const refQuery = branch ? `?ref=${encodeURIComponent(branch)}` : '';
    const collected = [];

    async function fetchFileItem(item) {
      if (item.content && item.encoding === 'base64') {
        return { path: item.path, content: decodeBase64Utf8(item.content) };
      }
      if (item.download_url) {
        const rawRes = await fetch(item.download_url);
        if (rawRes.ok) {
          return { path: item.path, content: await rawRes.text() };
        }
      }
      const data = await fetchGitHubJson(
        `https://api.github.com/repos/${owner}/${repo}/contents/${item.path}${refQuery}`
      );
      if (data.content) {
        return { path: data.path, content: decodeBase64Utf8(data.content) };
      }
      return null;
    }

    if (type === 'blob' && subpath) {
      const fileData = await fetchGitHubJson(
        `https://api.github.com/repos/${owner}/${repo}/contents/${subpath}${refQuery}`
      );
      const fetched = await fetchFileItem(fileData);
      if (fetched) collected.push(fetched);
    } else {
      const rootPath = subpath || '';
      const entries = await fetchGitHubJson(
        `https://api.github.com/repos/${owner}/${repo}/contents/${rootPath}${refQuery}`
      );
      const list = Array.isArray(entries) ? entries : [entries];

      const priorityFiles = ['SKILL.md', 'README.md', '.cursorrules', 'CLAUDE.md', '.windsurfrules'];
      for (const item of list) {
        if (item.type === 'file' && (priorityFiles.includes(item.name) || item.name.endsWith('.md'))) {
          if (collected.length < 8) {
            const f = await fetchFileItem(item);
            if (f) collected.push(f);
          }
        }
      }

      const skillsDir = list.find((item) => item.type === 'dir' && item.name.toLowerCase() === 'skills');
      if (skillsDir) {
        const subEntries = await fetchGitHubJson(
          `https://api.github.com/repos/${owner}/${repo}/contents/${skillsDir.path}${refQuery}`
        ).catch(() => []);
        if (Array.isArray(subEntries)) {
          for (const sub of subEntries.slice(0, 8)) {
            if (sub.type === 'file' && (sub.name.endsWith('.md') || sub.name.endsWith('.txt'))) {
              const f = await fetchFileItem(sub);
              if (f) collected.push(f);
            } else if (sub.type === 'dir') {
              const nested = await fetchGitHubJson(
                `https://api.github.com/repos/${owner}/${repo}/contents/${sub.path}/SKILL.md${refQuery}`
              ).catch(() => null);
              if (nested && nested.type === 'file') {
                const f = await fetchFileItem(nested);
                if (f) collected.push(f);
              }
            }
          }
        }
      }
    }

    if (!collected.length) {
      throw new Error('لم يتم العثور على ملفات SKILL.md أو README.md أو تعليمات مهارات في هذا الرابط.');
    }

    const skillEntry = {
      id: uid('skill'),
      repoUrl: rawUrl.trim(),
      label: subpath ? `${owner}/${repo}/${subpath}` : `${owner}/${repo}`,
      enabled: true,
      importedAt: Date.now(),
      files: collected.map((f) => ({
        path: f.path,
        content: f.content.slice(0, 12000),
      })),
    };

    const existingIdx = state.skills.findIndex((s) => s.repoUrl === skillEntry.repoUrl);
    if (existingIdx >= 0) {
      state.skills[existingIdx] = skillEntry;
    } else {
      state.skills.push(skillEntry);
    }
    saveSkills(state.skills);
    renderSkillsBar();
    return skillEntry;
  }

  async function fetchUrlContext(url) {
    const gh = parseGitHubUrl(url);
    if (gh) {
      try {
        if (gh.type === 'blob' && gh.subpath) {
          const refQ = gh.branch ? `?ref=${encodeURIComponent(gh.branch)}` : '';
          const fileData = await fetchGitHubJson(
            `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${gh.subpath}${refQ}`
          );
          const content = fileData.content ? decodeBase64Utf8(fileData.content) : '';
          return `[محتوى ملف GitHub ${gh.owner}/${gh.repo}/${gh.subpath}]:\n${content.slice(0, 6000)}`;
        }
        const repoMeta = await fetchGitHubJson(`https://api.github.com/repos/${gh.owner}/${gh.repo}`);
        const readme = await fetchGitHubJson(`https://api.github.com/repos/${gh.owner}/${gh.repo}/readme`).catch(() => null);
        const readmeText = readme && readme.content ? decodeBase64Utf8(readme.content).slice(0, 4500) : '';
        return `[مستودع GitHub: ${repoMeta.full_name} — ${repoMeta.description || 'بدون وصف'}]\n${readmeText}`;
      } catch (err) {
        return `[تعذر قراءة رابط GitHub ${url}: ${err.message}]`;
      }
    }

    try {
      const readerUrl = `https://r.jina.ai/${url}`;
      const res = await fetch(readerUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      return `[محتوى الصفحة ${url}]:\n${text.slice(0, 6000)}`;
    } catch (err) {
      return `[تعذر جلب محتوى الرابط ${url}: ${err.message}]`;
    }
  }

  // --- Action Execution Engine ---

  async function executeApprovedAction(msg) {
    const action = msg.actionRequest;
    if (!action) return;

    action.status = 'running';
    action.resultMessage = 'جارٍ التحقق والاتصال...';
    persistChats();
    renderMessages();

    try {
      if (action.service === 'github') {
        await executeGitHubAction(action);
      } else if (action.service === 'vercel') {
        await executeVercelAction(action);
      } else if (action.service === 'webhook') {
        await executeWebhookAction(action);
      } else {
        throw new Error(`خدمة غير مدعومة: ${action.service}`);
      }
      action.status = 'completed';
      showToast('تم تنفيذ العملية بنجاح.', 'success');
    } catch (err) {
      action.status = 'error';
      action.resultMessage = err.message || 'فشل تنفيذ العملية.';
      showToast(action.resultMessage, 'error');
    }

    persistChats();
    renderMessages();
  }

  async function executeGitHubAction(action) {
    const token = state.connections.github.token;
    if (!token) {
      throw new Error('يرجى ربط GitHub Token أولاً من نافذة الاتصال.');
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const t = action.target || {};
    let owner = t.owner || state.connections.github.username;
    if (!owner) {
      const user = await verifyGitHubToken(token);
      owner = user.login;
      state.connections.github.username = owner;
      saveConnections(state.connections);
      renderTopbarStatus();
    }

    const repo = (t.repo || '').trim();
    if (!repo) {
      throw new Error('اسم المستودع (repo) مفقود في الطلب.');
    }

    let repoUrl = `https://github.com/${owner}/${repo}`;

    if (action.actionType === 'create_repo' || action.actionType === 'create_repo_and_push') {
      action.resultMessage = `جارٍ إنشاء المستودع ${repo}...`;
      renderMessages();

      const createRes = await fetch('https://api.github.com/user/repos', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: repo,
          description: t.description || '',
          private: Boolean(t.isPrivate),
          auto_init: Boolean(action.files && action.files.length === 0),
        }),
      });

      if (!createRes.ok) {
        const errData = await createRes.json().catch(() => ({}));
        const alreadyExists =
          createRes.status === 422 &&
          JSON.stringify(errData).toLowerCase().includes('already exists');
        if (!alreadyExists) {
          throw new Error(errData.message || `فشل إنشاء المستودع (${createRes.status})`);
        }
      } else {
        const created = await createRes.json();
        repoUrl = created.html_url || repoUrl;
        owner = created.owner?.login || owner;
      }
    }

    if (action.files && action.files.length) {
      const total = action.files.length;
      for (let i = 0; i < total; i++) {
        const file = action.files[i];
        const cleanPath = file.path.replace(/^\/+/, '');
        action.resultMessage = `جارٍ رفع ملف ${i + 1} من ${total}: ${cleanPath}`;
        renderMessages();

        const encodedPath = cleanPath
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const apiEndpoint = `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}`;

        let existingSha;
        const checkRes = await fetch(apiEndpoint, { headers });
        if (checkRes.ok) {
          const existing = await checkRes.json().catch(() => null);
          if (existing && existing.sha) existingSha = existing.sha;
        }

        const putBody = {
          message: `Add/update ${cleanPath} via بوابة المطور`,
          content: encodeBase64Utf8(file.content || ''),
        };
        if (t.branch) putBody.branch = t.branch;
        if (existingSha) putBody.sha = existingSha;

        const putRes = await fetch(apiEndpoint, {
          method: 'PUT',
          headers,
          body: JSON.stringify(putBody),
        });

        if (!putRes.ok) {
          const errData = await putRes.json().catch(() => ({}));
          throw new Error(`فشل رفع ${cleanPath}: ${errData.message || putRes.status}`);
        }
      }
    }

    action.resultUrl = repoUrl;
    action.resultMessage = action.files?.length
      ? `تم التنفيذ بنجاح ورفع ${action.files.length} ملفات إلى GitHub:`
      : 'تم إنشاء مستودع GitHub بنجاح:';
  }

  async function executeVercelAction(action) {
    const { token, teamId } = state.connections.vercel;
    if (!token) {
      throw new Error('يرجى ربط Vercel Token أولاً من نافذة الاتصال.');
    }
    if (!action.files || !action.files.length) {
      throw new Error('لا توجد ملفات مرفقة للنشر على Vercel.');
    }

    const projectName = String(action.target?.projectName || action.target?.name || 'devgate-site')
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .slice(0, 52);

    action.resultMessage = `جارٍ نشر ${action.files.length} ملفات إلى Vercel...`;
    renderMessages();

    const endpoint = teamId
      ? `https://api.vercel.com/v13/deployments?teamId=${encodeURIComponent(teamId)}`
      : 'https://api.vercel.com/v13/deployments';

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: projectName,
        files: action.files.map((f) => ({
          file: f.path.replace(/^\/+/, ''),
          data: f.content || '',
        })),
        projectSettings: {
          framework: null,
        },
        target: action.target?.target === 'production' ? 'production' : undefined,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error?.message || `فشل النشر على Vercel (${res.status})`);
    }

    const liveUrl = data.url ? `https://${data.url}` : '';
    action.resultUrl = liveUrl;
    action.resultMessage = 'تم النشر على Vercel بنجاح:';
  }

  async function executeWebhookAction(action) {
    const wh = state.connections.webhook;
    const url = action.target?.url || wh.url;
    if (!url) {
      throw new Error('يرجى إعداد رابط الموقع الخارجي / Webhook أولاً من نافذة الاتصال.');
    }

    const method = (action.target?.method || wh.method || 'POST').toUpperCase();
    const headers = { 'Content-Type': 'application/json' };
    if (wh.token) {
      headers.Authorization = wh.token.startsWith('Bearer ') ? wh.token : `Bearer ${wh.token}`;
    }

    const bodyObj =
      action.payload !== undefined
        ? action.payload
        : action.files?.length
          ? { files: action.files }
          : { title: action.title, target: action.target };

    const res = await fetch(url, {
      method,
      headers,
      body: typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj),
    });

    const respText = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`استجاب الرابط الخارجي بخطأ (${res.status}): ${respText.slice(0, 200)}`);
    }

    action.resultUrl = safeUrl(url);
    action.resultMessage = `تم الإرسال بنجاح (${res.status}). ${respText ? `الرد: ${respText.slice(0, 180)}` : ''}`;
  }

  // --- OpenRouter Chat Engine ---

  function buildSystemPrompt() {
    const conn = state.connections;
    const activeSkills = state.skills.filter((s) => s.enabled);

    const statusLines = [
      `- GitHub: ${conn.github.token ? `متصل (المستخدم: ${conn.github.username || 'غير متحقق بعد'})` : 'غير متصل'}`,
      `- Vercel: ${conn.vercel.token ? `متصل (${conn.vercel.username || 'جاهز'})` : 'غير متصل'}`,
      `- Webhook/موقع مخصص: ${conn.webhook.url ? `مهيأ (${conn.webhook.name || conn.webhook.url})` : 'غير مهيأ'}`,
    ];

    let prompt = `أنت مساعد برمجي ووكيل تنفيذ ذكي تعمل داخل "بوابة المطور" باللغة العربية.
حالة الاتصالات الحالية لدى المستخدم:
${statusLines.join('\n')}

قواعد مهمة:
1. قدّم شرحاً واضحاً ومختصراً بالعربية، وضع الأكواد داخل كتل كود قياسية مع تحديد اللغة (مثل \`\`\`html أو \`\`\`js).
2. عندما يطلب المستخدم إنشاء مستودع GitHub أو رفع/تعديل ملفات أو مجلدات في GitHub أو نشر ملفات إلى Vercel أو إرسال بيانات إلى Webhook مخصص، لا تقل أنك لا تستطيع؛ بل أرفق في نهاية ردك كتلة أمر مهيكلة واحدة بصيغة \`\`\`action-request ... \`\`\` تحتوي على JSON صالح لكي تظهر للمستخدم نافذة طلب الإذن الموحدة للموافقة قبل التنفيذ:

\`\`\`action-request
{
  "service": "github" | "vercel" | "webhook",
  "actionType": "create_repo" | "push_files" | "create_repo_and_push" | "deploy" | "webhook_send",
  "title": "وصف موجز للعملية بالعربية",
  "target": {
    "owner": "${conn.github.username || 'github-username'}",
    "repo": "repo-name",
    "isPrivate": false,
    "description": "وصف المستودع",
    "projectName": "vercel-project-name"
  },
  "files": [
    { "path": "index.html", "content": "..." },
    { "path": "src/app.js", "content": "..." }
  ]
}
\`\`\`

3. عند إنشاء عدة ملفات أو مجلدات، ضعها كلها في مصفوفة "files" داخل كتلة \`\`\`action-request\`\`\` واحدة فقط (بمسارات مثل "folder/file.js") لكي يراجعها المستخدم في بطاقة موافقة واحدة.
4. لطلبات Webhook المخصص استخدم الحقل "payload" بدلاً من "files" (أو "files" إذا طلب إرسال ملفات).`;

    if (activeSkills.length) {
      prompt += `\n\n--- تعليمات السكلات والأتمتة المستوردة والمفعلة ---\n`;
      for (const skill of activeSkills) {
        prompt += `\n[مهارة مستوردة: ${skill.label}]\n`;
        for (const f of skill.files) {
          prompt += `\n--- ${f.path} ---\n${f.content}\n`;
        }
      }
    }

    return prompt;
  }

  async function handleSendMessage(e) {
    e.preventDefault();
    if (state.isSending) return;

    const rawText = el.chatInput.value.trim();
    const attachments = [...state.pendingAttachments];

    if (!rawText && !attachments.length) return;

    if (!state.connections.openrouter.apiKey) {
      showToast('أدخل مفتاح OpenRouter API أولاً من نافذة الاتصال.', 'error');
      openModal(el.connectionsModal);
      return;
    }

    const chat = getActiveChat();
    if (chat.messages.length === 0 && rawText) {
      chat.title = rawText.slice(0, 42) + (rawText.length > 42 ? '...' : '');
    }

    const userMsg = {
      id: uid('msg'),
      role: 'user',
      content: rawText,
      attachments: attachments.map((a) => ({
        kind: a.kind,
        name: a.name,
        dataUrl: a.kind === 'image' ? a.dataUrl : undefined,
        textContent: a.kind === 'text' ? a.textContent : undefined,
      })),
      timestamp: Date.now(),
    };

    chat.messages.push(userMsg);
    chat.updatedAt = Date.now();
    state.pendingAttachments = [];
    el.chatInput.value = '';
    autoResizeTextarea();
    persistChats();
    renderSidebarChats();
    renderAttachmentsPreview();
    renderMessages();

    state.isSending = true;
    el.sendBtn.disabled = true;
    el.sendBtn.textContent = 'جارٍ الإرسال...';

    // Temporary loading indicator message in DOM
    const loadingRow = document.createElement('article');
    loadingRow.className = 'message-row assistant';
    loadingRow.innerHTML = `
      <div class="message-meta"><span class="message-role">المساعد الذكي</span></div>
      <div class="message-card"><span class="inline-feedback">جارٍ التفكير وقراءة أي روابط مرفقة...</span></div>
    `;
    el.messagesContainer.appendChild(loadingRow);
    el.messagesContainer.scrollTop = el.messagesContainer.scrollHeight;

    try {
      // Fetch URLs mentioned in user's message
      const urls = extractUrls(rawText);
      let urlContextBlock = '';
      if (urls.length) {
        const fetchedContexts = await Promise.all(urls.map((u) => fetchUrlContext(u)));
        urlContextBlock = `\n\n--- محتوى الروابط المستخرجة تلقائياً ---\n${fetchedContexts.join('\n\n')}`;
      }

      const apiMessages = [{ role: 'system', content: buildSystemPrompt() }];

      for (const m of chat.messages) {
        if (m.role === 'assistant') {
          apiMessages.push({ role: 'assistant', content: m.rawContent || m.content || '' });
          continue;
        }

        let textPart = m.content || '';
        const textFiles = (m.attachments || []).filter((a) => a.kind === 'text' && a.textContent !== undefined);
        if (textFiles.length) {
          textPart +=
            '\n\n--- ملفات مرفقة من المستخدم ---\n' +
            textFiles.map((f) => `[ملف: ${f.name}]\n\`\`\`\n${f.textContent.slice(0, 12000)}\n\`\`\``).join('\n\n');
        }
        if (m.id === userMsg.id && urlContextBlock) {
          textPart += urlContextBlock;
        }

        const images = (m.attachments || []).filter((a) => a.kind === 'image' && a.dataUrl);
        if (images.length) {
          const contentArray = [];
          if (textPart.trim()) contentArray.push({ type: 'text', text: textPart });
          for (const img of images) {
            contentArray.push({ type: 'image_url', image_url: { url: img.dataUrl } });
          }
          apiMessages.push({ role: 'user', content: contentArray });
        } else {
          apiMessages.push({ role: 'user', content: textPart });
        }
      }

      const model = getActiveModelName();
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${state.connections.openrouter.apiKey}`,
          'HTTP-Referer': window.location.origin,
          'X-Title': 'Developer Gate',
        },
        body: JSON.stringify({
          model,
          messages: apiMessages,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error?.message || `خطأ OpenRouter (${response.status})`);
      }

      const rawAssistantText = data.choices?.[0]?.message?.content || 'لم يتم استلام رد من النموذج.';
      const { displayText, actionRequest } = parseAssistantResponse(rawAssistantText);

      const assistantMsg = {
        id: uid('msg'),
        role: 'assistant',
        content: displayText,
        rawContent: rawAssistantText,
        actionRequest,
        model: data.model || model,
        timestamp: Date.now(),
      };

      chat.messages.push(assistantMsg);
      chat.updatedAt = Date.now();
      persistChats();
      renderSidebarChats();
    } catch (err) {
      const errorMsg = {
        id: uid('msg'),
        role: 'assistant',
        content: `حدث خطأ أثناء الاتصال بالنموذج:\n${err.message || 'خطأ غير معروف'}`,
        timestamp: Date.now(),
      };
      chat.messages.push(errorMsg);
      persistChats();
      showToast(err.message || 'تعذر الاتصال بـ OpenRouter.', 'error');
    } finally {
      state.isSending = false;
      el.sendBtn.disabled = false;
      el.sendBtn.textContent = 'إرسال';
      renderMessages();
    }
  }

  // --- File Handling ---

  function handleSelectedFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = () => {
          state.pendingAttachments.push({
            kind: 'image',
            name: file.name,
            dataUrl: String(reader.result || ''),
          });
          renderAttachmentsPreview();
        };
        reader.readAsDataURL(file);
      } else {
        const reader = new FileReader();
        reader.onload = () => {
          state.pendingAttachments.push({
            kind: 'text',
            name: file.name,
            textContent: String(reader.result || ''),
          });
          renderAttachmentsPreview();
        };
        reader.readAsText(file);
      }
    }
  }

  // --- Chat Management ---

  function startNewChat() {
    const next = createChatObject();
    state.chats.unshift(next);
    state.activeChatId = next.id;
    persistChats();
    renderAll();
    toggleSidebar(false);
    el.chatInput.focus();
  }

  function deleteChat(chatId) {
    state.chats = state.chats.filter((c) => c.id !== chatId);
    if (!state.chats.length) {
      const fresh = createChatObject();
      state.chats = [fresh];
      state.activeChatId = fresh.id;
    } else if (state.activeChatId === chatId) {
      state.activeChatId = state.chats[0].id;
    }
    persistChats();
    renderAll();
  }

  function autoResizeTextarea() {
    el.chatInput.style.height = 'auto';
    el.chatInput.style.height = `${Math.min(el.chatInput.scrollHeight, 180)}px`;
  }

  // --- OAuth Redirect Callback Support ---

  async function handleOAuthCallbackIfPresent() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (!code) return;

    const proxyUrl = state.connections.github.oauthProxyUrl;
    if (!proxyUrl) {
      showToast('تم استلام رمز OAuth، لكن يلزم إدخال رابط Token Exchange Proxy لإتمام التبادل.', 'error');
      return;
    }

    try {
      const res = await fetch(proxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          client_id: state.connections.github.oauthClientId,
          redirect_uri: state.connections.github.oauthRedirectUrl || window.location.origin + window.location.pathname,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.access_token) {
        throw new Error(data.error_description || data.error || 'فشل تبادل رمز OAuth.');
      }
      state.connections.github.token = data.access_token;
      const user = await verifyGitHubToken(data.access_token);
      state.connections.github.username = user.login;
      saveConnections(state.connections);
      window.history.replaceState({}, document.title, window.location.pathname);
      renderAll();
      showToast(`تم ربط GitHub عبر OAuth: @${user.login}`, 'success');
    } catch (err) {
      showToast(err.message || 'فشل إتمام GitHub OAuth.', 'error');
    }
  }

  // --- Event Listeners ---

  function bindEvents() {
    el.sidebarToggleBtn.addEventListener('click', () => toggleSidebar());
    el.sidebarBackdrop.addEventListener('click', () => toggleSidebar(false));
    el.newChatTopBtn.addEventListener('click', startNewChat);
    el.newChatSidebarBtn.addEventListener('click', startNewChat);

    el.openConnectionsBtn.addEventListener('click', () => {
      renderConnectionsForm();
      openModal(el.connectionsModal);
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });

    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.hidden = true;
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closePlusMenu();
        document.querySelectorAll('.modal-overlay').forEach((m) => {
          m.hidden = true;
        });
      }
    });

    document.querySelectorAll('.toggle-secret-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.getAttribute('data-target'));
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? 'إخفاء' : 'إظهار';
      });
    });

    el.orModelSelect.addEventListener('change', () => {
      el.orCustomModelWrap.hidden = el.orModelSelect.value !== 'custom';
    });

    el.saveOpenRouterBtn.addEventListener('click', () => {
      const apiKey = el.orApiKey.value.trim();
      const model = el.orModelSelect.value;
      const customModel = el.orCustomModel.value.trim();

      if (!apiKey) {
        showToast('أدخل مفتاح OpenRouter API أولاً.', 'error');
        return;
      }
      if (model === 'custom' && !customModel) {
        showToast('اكتب اسم النموذج المخصص.', 'error');
        return;
      }

      state.connections.openrouter = {
        apiKey,
        model,
        customModel,
        verified: true,
      };
      saveConnections(state.connections);
      renderAll();
      showToast('تم حفظ اتصال OpenRouter محلياً.', 'success');
    });

    el.verifyGithubBtn.addEventListener('click', async () => {
      const token = el.ghToken.value.trim();
      if (!token) {
        showToast('أدخل GitHub Token أولاً.', 'error');
        return;
      }
      el.verifyGithubBtn.disabled = true;
      el.verifyGithubBtn.textContent = 'جارٍ التحقق...';
      try {
        const user = await verifyGitHubToken(token);
        state.connections.github.token = token;
        state.connections.github.username = user.login;
        saveConnections(state.connections);
        renderAll();
        showToast(`تم الاتصال بحساب GitHub: @${user.login}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        el.verifyGithubBtn.disabled = false;
        el.verifyGithubBtn.textContent = 'اتصال وتحقق';
      }
    });

    el.toggleGhOauthBtn.addEventListener('click', () => {
      el.ghOauthPanel.hidden = !el.ghOauthPanel.hidden;
    });

    el.startGhOauthBtn.addEventListener('click', () => {
      const clientId = el.ghOauthClientId.value.trim();
      const redirectUri = el.ghOauthRedirectUrl.value.trim() || window.location.origin + window.location.pathname;
      const proxyUrl = el.ghOauthProxyUrl.value.trim();

      state.connections.github.oauthClientId = clientId;
      state.connections.github.oauthRedirectUrl = redirectUri;
      state.connections.github.oauthProxyUrl = proxyUrl;
      saveConnections(state.connections);

      if (!clientId) {
        showToast('أدخل GitHub OAuth Client ID أولاً.', 'error');
        return;
      }

      const authUrl = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=repo`;
      window.location.href = authUrl;
    });

    el.verifyVercelBtn.addEventListener('click', async () => {
      const token = el.vcToken.value.trim();
      const teamId = el.vcTeamId.value.trim();
      if (!token) {
        showToast('أدخل Vercel Token أولاً.', 'error');
        return;
      }
      el.verifyVercelBtn.disabled = true;
      el.verifyVercelBtn.textContent = 'جارٍ التحقق...';
      try {
        const data = await verifyVercelToken(token, teamId);
        const username = data.user?.username || data.user?.name || data.user?.email || 'Vercel User';
        state.connections.vercel = { token, teamId, username };
        saveConnections(state.connections);
        renderAll();
        showToast(`تم الاتصال بحساب Vercel: @${username}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        el.verifyVercelBtn.disabled = false;
        el.verifyVercelBtn.textContent = 'اتصال وتحقق';
      }
    });

    el.saveWebhookBtn.addEventListener('click', () => {
      const url = el.whUrl.value.trim();
      if (url && !safeUrl(url)) {
        showToast('رابط الـ Webhook غير صالح (يجب أن يبدأ بـ https:// أو http://).', 'error');
        return;
      }
      state.connections.webhook = {
        name: el.whName.value.trim(),
        method: el.whMethod.value,
        url,
        token: el.whToken.value.trim(),
      };
      saveConnections(state.connections);
      renderAll();
      showToast('تم حفظ إعدادات الرابط الخارجي محلياً.', 'success');
    });

    el.disconnectAllBtn.addEventListener('click', () => {
      state.connections = deepClone(DEFAULT_CONNECTIONS);
      saveConnections(state.connections);
      renderAll();
      showToast('تم حذف جميع المفاتيح وقطع الاتصال.', 'info');
    });

    // Plus Menu on right side of chat box
    el.plusMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = el.plusPopupMenu.hidden;
      el.plusPopupMenu.hidden = !willOpen;
      el.plusMenuBtn.setAttribute('aria-expanded', String(willOpen));
    });

    document.addEventListener('click', (e) => {
      if (!el.plusPopupMenu.hidden && !el.plusPopupMenu.contains(e.target) && e.target !== el.plusMenuBtn) {
        closePlusMenu();
      }
    });

    el.menuUploadFileBtn.addEventListener('click', () => {
      closePlusMenu();
      el.filePickerInput.click();
    });

    el.filePickerInput.addEventListener('change', (e) => {
      handleSelectedFiles(e.target.files);
      el.filePickerInput.value = '';
    });

    el.menuImportSkillsBtn.addEventListener('click', () => {
      closePlusMenu();
      el.skillsImportFeedback.hidden = true;
      el.skillRepoUrl.value = '';
      openModal(el.skillsImportModal);
    });

    el.manageSkillsBtn.addEventListener('click', () => {
      renderSkillsManageList();
      openModal(el.skillsManageModal);
    });

    el.openImportFromManageBtn.addEventListener('click', () => {
      closeModal('skills-manage-modal');
      el.skillsImportFeedback.hidden = true;
      openModal(el.skillsImportModal);
    });

    el.skillsImportForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = el.skillRepoUrl.value.trim();
      if (!url) return;

      el.importSkillSubmitBtn.disabled = true;
      el.importSkillSubmitBtn.textContent = 'جارٍ الاستيراد...';
      el.skillsImportFeedback.hidden = false;
      el.skillsImportFeedback.className = 'inline-feedback';
      el.skillsImportFeedback.textContent = 'جارٍ جلب ملفات السكلات من GitHub...';

      try {
        const entry = await importSkillsFromGitHubUrl(url);
        el.skillsImportFeedback.className = 'inline-feedback success';
        el.skillsImportFeedback.textContent = `تم استيراد وتفعيل ${entry.files.length} ملفات من ${entry.label}`;
        showToast(`تم تفعيل سكلات ${entry.label}`, 'success');
        setTimeout(() => closeModal('skills-import-modal'), 900);
      } catch (err) {
        el.skillsImportFeedback.className = 'inline-feedback error';
        el.skillsImportFeedback.textContent = err.message;
      } finally {
        el.importSkillSubmitBtn.disabled = false;
        el.importSkillSubmitBtn.textContent = 'استيراد وتفعيل';
      }
    });

    el.chatForm.addEventListener('submit', handleSendMessage);

    el.chatInput.addEventListener('input', autoResizeTextarea);
    el.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        el.chatForm.requestSubmit();
      }
    });
  }

  // --- Self-Checks (usable in browser console) ---
  window.__devgateSelfCheck = function () {
    const assert = (cond, msg) => {
      if (!cond) throw new Error(`SelfCheck Failed: ${msg}`);
    };
    const sampleAr = 'مرحباً بالعالم 🚀 const x = 42;';
    assert(decodeBase64Utf8(encodeBase64Utf8(sampleAr)) === sampleAr, 'UTF-8 Base64 roundtrip');

    const gh1 = parseGitHubUrl('https://github.com/octocat/hello-world');
    assert(gh1 && gh1.owner === 'octocat' && gh1.repo === 'hello-world', 'GitHub repo URL');

    const gh2 = parseGitHubUrl('https://github.com/user/skills-repo/tree/main/skills/my-skill');
    assert(gh2 && gh2.branch === 'main' && gh2.subpath === 'skills/my-skill', 'GitHub tree URL');

    const parsed = parseAssistantResponse(
      'سأرفع الملفات الآن:\n```action-request\n{"service":"github","actionType":"create_repo_and_push","title":"إنشاء موقع","target":{"repo":"demo"},"files":[{"path":"index.html","content":"<h1>أهلاً</h1>"}]}\n```'
    );
    assert(parsed.actionRequest && parsed.actionRequest.files.length === 1, 'Action request batch parse');
    assert(!parsed.displayText.includes('action-request'), 'Action fence stripped from prose');
    return 'All self-checks passed';
  };

  // --- Init ---
  ensureActiveChat();
  bindEvents();
  renderAll();
  handleOAuthCallbackIfPresent();
})();
