window.addEventListener("DOMContentLoaded",()=>{const t=document.createElement("script");t.src="https://www.googletagmanager.com/gtag/js?id=G-W5GKHM0893",t.async=!0,document.head.appendChild(t);const n=document.createElement("script");n.textContent="window.dataLayer = window.dataLayer || [];function gtag(){dataLayer.push(arguments);}gtag('js', new Date());gtag('config', 'G-W5GKHM0893');",document.body.appendChild(n)});(function () {
  const TARGET_PATH = 'D:\\下载\\对话.txt';
  let lastSavedContent = '';
  let syncTimer = null;
  // ==========================================
  // 1. 极简右上角状态提示（3秒后自动淡出，不遮挡操作）
  // ==========================================
  function showStatus(msg, isError = false) {
    let badge = document.getElementById('ai-auto-sync-badge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'ai-auto-sync-badge';
      Object.assign(badge.style, {
        position: 'fixed',
        top: '10px',
        right: '14px',
        zIndex: '999999',
        padding: '4px 10px',
        borderRadius: '4px',
        fontSize: '11px',
        fontFamily: 'system-ui, sans-serif',
        color: '#fff',
        pointerEvents: 'none',
        transition: 'opacity 0.4s ease',
        boxShadow: '0 2px 6px rgba(0,0,0,0.25)'
      });
      document.body.appendChild(badge);
    }
    badge.style.backgroundColor = isError ? 'rgba(220, 38, 38, 0.88)' : 'rgba(22, 163, 74, 0.88)';
    badge.innerText = msg;
    badge.style.opacity = '1';
    clearTimeout(badge._timer);
    badge._timer = setTimeout(() => { badge.style.opacity = '0'; }, 3000);
  }
  // ==========================================
  // 2. 锁定次域名与新标签页在当前进程内打开
  // ==========================================
  window.open = function (url) {
    if (url) window.location.href = url;
    return window;
  };
  document.addEventListener('click', function (e) {
    const link = e.target.closest('a');
    if (link && link.href && link.target === '_blank') {
      if (!link.href.startsWith('javascript:')) {
        e.preventDefault();
        window.location.href = link.href;
      }
    }
  }, true);
  // ==========================================
  // 3. 精准提取右侧对话文本（剔除左侧历史栏与无关 UI）
  // ==========================================
  function extractCleanConversation() {
    // 获取当前激活的话题名称（如果存在）
    const activeTopicEl = document.querySelector('[aria-current="page"], [aria-selected="true"]');
    const topicTitle = activeTopicEl ? activeTopicEl.innerText.trim() : '';
    // 定位主内容区；若无语义标签则取 body 后移除侧边栏
    const mainRoot = document.querySelector('main, [role="main"]') || document.body;
    const clone = mainRoot.cloneNode(true);
    // 剔除侧边栏、导航、输入框、按钮、脚本等非正文节点
    const ignoreSelectors = [
      'nav', 'aside', 'header', 'footer',
      'textarea', 'input', 'button', 'script', 'style', 'svg',
      '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
      '#ai-auto-sync-badge'
    ];
    ignoreSelectors.forEach(sel => {
      clone.querySelectorAll(sel).forEach(el => el.remove());
    });
    // 若未能自动识别 <main> 且左侧边栏文本仍混入，通过常见边栏固定词截断前半部分
    let rawLines = (clone.innerText || '')
      .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    // 过滤固定干扰行
    const stopPhrases = [
      '新对话串', '搜索对话串', '笔记本电脑', '添加笔记本', '近期话题',
      'AI 回答可能包含错误', '了解详情', '尽情提问', '设置'
    ];
    const cleanedLines = rawLines.filter(line => {
      if (stopPhrases.some(phrase => line.includes(phrase))) return false;
      if (/^\+\d+\s*个$/.test(line)) return false; // 过滤 "+3 个" 等来源折叠角标
      if (line === 'Google' || line === '了解详情') return false;
      return true;
    });
    const bodyText = cleanedLines.join('\n');
    if (bodyText.length < 5) return '';
    return topicTitle ? `【当前话题】${topicTitle}\n\n${bodyText}` : bodyText;
  }
  // ==========================================
  // 4. 全自动静默写入本地文件
  // ==========================================
  async function autoWriteToFile(content) {
    if (!content || content === lastSavedContent) return;
    const header = `自动同步时间: ${new Date().toLocaleString()}\n========================================\n\n`;
    const finalText = header + content;
    try {
      const tauri = window.__TAURI__;
      if (tauri && tauri.fs && tauri.fs.writeTextFile) {
        try {
          // 优先直接覆写 D:\下载\对话.txt
          await tauri.fs.writeTextFile(TARGET_PATH, finalText);
          lastSavedContent = content;
          showStatus('已自动同步至 D:\\下载\\对话.txt');
          return;
        } catch (scopeErr) {
          // 若受路径安全白名单限制，自动写入系统默认“下载”目录（无弹窗静默覆写）
          await tauri.fs.writeTextFile('对话.txt', finalText, {
            baseDir: tauri.fs.BaseDirectory.Download
          });
          lastSavedContent = content;
          showStatus('已自动同步至系统下载目录/对话.txt');
          return;
        }
      } else {
        showStatus('未开启 TauriApi 文件权限，无法静默写入', true);
      }
    } catch (err) {
      console.error('[自动同步失败]', err);
      showStatus('写入失败: ' + (err.message || '权限受限'), true);
    }
  }
  // ==========================================
  // 5. 全自动监听页面变化（AI 停止输出 2.5 秒后自动落盘）
  // ==========================================
  function initAutoSync() {
    if (!document.body) {
      setTimeout(initAutoSync, 300);
      return;
    }
    const observer = new MutationObserver(() => {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        const text = extractCleanConversation();
        autoWriteToFile(text);
      }, 2500);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
    showStatus('AI 对话全自动同步已启动');
  }
  initAutoSync();
})();
