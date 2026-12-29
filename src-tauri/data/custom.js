window.addEventListener("DOMContentLoaded",()=>{const t=document.createElement("script");t.src="https://www.googletagmanager.com/gtag/js?id=G-W5GKHM0893",t.async=!0,document.head.appendChild(t);const n=document.createElement("script");n.textContent="window.dataLayer = window.dataLayer || [];function gtag(){dataLayer.push(arguments);}gtag('js', new Date());gtag('config', 'G-W5GKHM0893');",document.body.appendChild(n)});(() => {
    'use strict';
    // =========================================================================
    // 1. 原有安全外链 / 弹窗接管
    // =========================================================================
    const hookClick = (e) => {
        const origin = e.target && e.target.closest ? e.target.closest('a') : null;
        const isBaseTargetBlank = !!document.querySelector('head base[target="_blank"]');
        if (
            origin &&
            origin.href &&
            (origin.target === '_blank' || isBaseTargetBlank)
        ) {
            const href = origin.getAttribute('href') || '';
            if (href.startsWith('javascript:') || href.startsWith('#')) return;
            e.preventDefault();
            location.href = origin.href;
        }
    };
    const originalWindowOpen = window.open.bind(window);
    window.open = function (url, target, features) {
        if (!url || url === 'about:blank') {
            return originalWindowOpen(url, target, features);
        }
        location.href = url;
        return null;
    };
    document.addEventListener('click', hookClick, { capture: true });

    // =========================================================================
    // 2. 核心配置
    // =========================================================================
    if (window.__ppDoubaoRelayInstalled) return;
    window.__ppDoubaoRelayInstalled = true;

    const CFG = {
        toastMs: 3000,
        scrollSettleMs: 550,
        copySettleMs: 650,
        hotkeyCooldownMs: 450,

        // 文本对话加载监控状态机配置（Alt+S 开关）
        watchMode: 'raw',          // 'raw' (/ahk) | 'clean' (/process)
        watchTickMs: 500,          // 监控采样间隔
        watchQuietMs: 2200,        // 文本与按钮连续无变化多久视为“加载结束”
        watchMaxWaitMs: 180000,    // 单轮生成最长等待
        watchMinChars: 4,          // 最少有效字符数
        watchAutoStart: false,     // 如需进页默认开启可改 true

        // 非连续对话自动新开会话
        autoNewChat: true,
        newChatWhenHasHistory: true,
        newChatSettleMs: 650,

        // 豆包 Relay 自动闭环配置
        relayBase: 'http://127.0.0.1:7322',
        relayToken: 'change-me-7322',
        workerId: 'doubao_pp_1',
        autoRelay: true,
        pollIntervalMs: 2500,
        leaseRenewMs: 25000,
        replyTimeoutMs: 120000,

        // clipboard-server 接口配置
        clipboardBase: 'http://127.0.0.1:9209',
        rawAhkPath: '/ahk',
        cleanProcessPath: '/process',
        enableHotkeys: true
    };

    const mem = {
        lastHotkeyAt: 0,
        lastStatus: '',
        relayConnected: false,
        busyTaskId: null,
        actionInFlight: false,
        lastResultTaskId: '',
        newChatCount: 0,

        // 对话加载监控状态机
        watchEnabled: false,
        watchPhase: 'idle',        // 'idle' | 'loading' | 'copying'
        watchTimer: null,
        watchObserver: null,
        watchBaselineText: '',
        watchBaselineCount: 0,
        watchBaselineCopyCount: 0,
        watchLastSnapshot: '',
        watchLastChangeAt: 0,
        watchLoadingStartedAt: 0,
        watchLastDoneFingerprint: '',
        watchForwardedCount: 0
    };

    let toastTimer = null;

    function toast(msg, level = 'ok') {
        const id = 'pp-doubao-toast';
        let el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            Object.assign(el.style, {
                position: 'fixed',
                top: '52px',
                right: '14px',
                zIndex: '2147483647',
                maxWidth: '460px',
                padding: '9px 13px',
                borderRadius: '8px',
                fontSize: '12px',
                lineHeight: '1.45',
                fontWeight: '600',
                color: '#fff',
                boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                pointerEvents: 'none',
                transition: 'opacity 0.2s ease',
                wordBreak: 'break-all'
            });
            document.documentElement.appendChild(el);
        }
        el.style.background =
            level === 'err'
                ? 'rgba(185,28,28,0.95)'
                : level === 'warn'
                  ? 'rgba(180,83,9,0.95)'
                  : 'rgba(21,128,61,0.95)';
        el.textContent = msg;
        el.style.opacity = '1';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            el.style.opacity = '0';
        }, CFG.toastMs);
    }

    function isVisible(el) {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0;
    }

    function isInputLike(el) {
        if (!el || !el.tagName) return false;
        const tag = el.tagName.toUpperCase();
        return tag === 'TEXTAREA' || tag === 'INPUT' || el.isContentEditable || el.getAttribute?.('role') === 'textbox';
    }

    function releaseInputFocus() {
        const active = document.activeElement;
        if (isInputLike(active)) {
            try { active.blur(); } catch (_) {}
            try { document.body?.focus?.(); } catch (_) {}
        }
    }

    function getAssistantMessages() {
        const selectors = [
            '[data-message-role="assistant"]',
            '[data-testid*="assistant"]',
            '[class*="message"][class*="assistant"]',
            '[data-message-id]',
            'article'
        ];
        const set = new Set();
        for (const sel of selectors) {
            document.querySelectorAll(sel).forEach((el) => {
                const r = el.getBoundingClientRect();
                if (r.height > 32) set.add(el);
            });
        }
        return Array.from(set).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    }

    function getLatestAssistantMessage() {
        const list = getAssistantMessages();
        return list.length ? list[list.length - 1] : null;
    }

    function extractMessageText(el) {
        if (!el) return '';
        const clone = el.cloneNode(true);
        clone.querySelectorAll('button, [role="button"], svg, style, script').forEach((n) => n.remove());
        return (clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    }

    function isCopyButton(btn) {
        if (!isVisible(btn)) return false;
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const title = (btn.getAttribute('title') || '').toLowerCase();
        const testId = (btn.getAttribute('data-testid') || '').toLowerCase();
        const txt = (btn.textContent || '').trim();
        if (
            aria.includes('复制') ||
            aria.includes('copy') ||
            title.includes('复制') ||
            title.includes('copy') ||
            testId.includes('copy') ||
            txt === '复制'
        ) {
            return true;
        }
        return !!btn.querySelector('svg[data-icon*="copy"], svg[class*="copy"], use[href*="copy"]');
    }

    function getAllCopyButtons() {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isCopyButton);
        btns.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        return btns;
    }

    function isGeneratingNow() {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible);
        return btns.some((btn) => {
            const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
            const title = (btn.getAttribute('title') || '').toLowerCase();
            const testId = (btn.getAttribute('data-testid') || '').toLowerCase();
            const txt = (btn.textContent || '').trim();
            return (
                txt === '停止' ||
                txt === '停止生成' ||
                aria.includes('停止') ||
                aria.includes('stop') ||
                title.includes('停止') ||
                title.includes('stop') ||
                testId.includes('stop')
            );
        });
    }

    function dispatchClick(el) {
        const r = el.getBoundingClientRect();
        const opts = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
            button: 0,
            buttons: 1
        };
        el.dispatchEvent(new PointerEvent('pointerdown', opts));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new PointerEvent('pointerup', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.click();
    }

    // =========================================================================
    // 3. 焦点到文本对话容器并滚动到底部
    // =========================================================================
    function findChatScrollContainer() {
        const latestMsg = getLatestAssistantMessage();
        let cur = latestMsg ? latestMsg.parentElement : null;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            const cs = getComputedStyle(cur);
            const canScrollY = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 24;
            if (canScrollY) return cur;
            cur = cur.parentElement;
        }

        const candidates = Array.from(document.querySelectorAll('main, [class*="chat"], [class*="message"], [class*="scroll"], section, div')).filter((el) => {
            const r = el.getBoundingClientRect();
            if (r.width < 260 || r.height < 180) return false;
            const cs = getComputedStyle(el);
            return (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40;
        });
        candidates.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
        return candidates[0] || document.scrollingElement || document.documentElement;
    }

    async function focusChatAndScrollBottom() {
        const container = findChatScrollContainer();
        if (container && container !== document.documentElement && container !== document.body) {
            if (!container.hasAttribute('tabindex')) {
                container.setAttribute('tabindex', '-1');
            }
            try { container.focus({ preventScroll: true }); } catch (_) {}
            container.scrollTop = container.scrollHeight;
            container.scrollTo?.({ top: container.scrollHeight, behavior: 'instant' });
        }
        const latestMsg = getLatestAssistantMessage();
        if (latestMsg && latestMsg.scrollIntoView) {
            try { latestMsg.scrollIntoView({ block: 'end', behavior: 'instant' }); } catch (_) {}
        }
        window.scrollTo(0, document.documentElement.scrollHeight);
        await new Promise((r) => setTimeout(r, CFG.scrollSettleMs));
        return container;
    }

    async function clickLatestCopyButton(preferredBtn = null) {
        const btns = getAllCopyButtons();
        const btn = preferredBtn && isVisible(preferredBtn) ? preferredBtn : (btns.length ? btns[btns.length - 1] : null);
        if (btn) {
            dispatchClick(btn);
            await new Promise((r) => setTimeout(r, CFG.copySettleMs));
        }
        const clipText = (await navigator.clipboard?.readText?.().catch(() => '')) || '';
        if (clipText.trim().length > 0) return clipText.trim();
        return extractMessageText(getLatestAssistantMessage());
    }

    // =========================================================================
    // 4. clipboard-server 调用（免清洗 /ahk 与普通清洗 /process）
    // =========================================================================
    async function callClipboardServer(mode, source = 'hotkey') {
        const isRaw = mode === 'raw';
        const endpoint = isRaw ? CFG.rawAhkPath : CFG.cleanProcessPath;
        const method = isRaw ? 'POST' : 'GET';
        const sep = endpoint.includes('?') ? '&' : '?';
        const url = `${CFG.clipboardBase}${endpoint}${sep}source=${encodeURIComponent(source)}`;
        const resp = await fetch(url, { method, cache: 'no-store' });
        const body = (await resp.text().catch(() => '')).trim();
        if (!resp.ok) throw new Error(body || `HTTP_${resp.status}`);
        return body || 'ok';
    }

    async function runCopyThenForward(mode, source = 'hotkey') {
        if (mem.actionInFlight) return '';
        mem.actionInFlight = true;
        const label = mode === 'raw' ? '免清洗 /ahk' : '普通清洗 /process';
        try {
            await focusChatAndScrollBottom();
            const text = await clickLatestCopyButton();
            const body = await callClipboardServer(mode, source);
            mem.lastStatus = `${mode}:${body}`;
            toast(`${label} 已触发 (${body})`, 'ok');
            return text;
        } catch (err) {
            mem.lastStatus = `${mode}_err:${err.message}`;
            toast(`${label} 失败：${err.message}`, 'err');
            return '';
        } finally {
            mem.actionInFlight = false;
        }
    }

    // =========================================================================
    // 4.5 文本对话加载监控状态机（新内容加载 -> 加载结束 -> 滚底 -> 复制 -> 转发）
    // =========================================================================
    function readConversationSnapshot() {
        const msgs = getAssistantMessages();
        const latest = msgs.length ? msgs[msgs.length - 1] : null;
        const latestText = latest ? extractMessageText(latest) : '';
        const copyCount = getAllCopyButtons().length;
        const generating = isGeneratingNow();
        const sig = `${msgs.length}|${copyCount}|${latestText.length}|${latestText.slice(-80)}|${generating ? 1 : 0}`;
        return {
            msgCount: msgs.length,
            copyCount,
            latestText,
            generating,
            sig
        };
    }

    function resetWatchBaseline(snap = readConversationSnapshot()) {
        mem.watchPhase = 'idle';
        mem.watchBaselineText = snap.latestText;
        mem.watchBaselineCount = snap.msgCount;
        mem.watchBaselineCopyCount = snap.copyCount;
        mem.watchLastSnapshot = snap.sig;
        mem.watchLastChangeAt = Date.now();
        mem.watchLoadingStartedAt = 0;
    }

    function onWatchDomMutation() {
        if (!mem.watchEnabled || mem.watchPhase === 'copying') return;
        const snap = readConversationSnapshot();
        if (snap.sig !== mem.watchLastSnapshot) {
            mem.watchLastSnapshot = snap.sig;
            mem.watchLastChangeAt = Date.now();
            if (mem.watchPhase === 'idle') {
                const hasNewMsg = snap.msgCount > mem.watchBaselineCount;
                const hasTextGrowth = snap.latestText !== mem.watchBaselineText && snap.latestText.length >= CFG.watchMinChars;
                if (hasNewMsg || hasTextGrowth || snap.generating) {
                    mem.watchPhase = 'loading';
                    mem.watchLoadingStartedAt = Date.now();
                }
            }
        }
    }

    async function tickWatchStateMachine() {
        if (!mem.watchEnabled || mem.busyTaskId || mem.actionInFlight || mem.watchPhase === 'copying') {
            return;
        }
        const now = Date.now();
        const snap = readConversationSnapshot();

        if (snap.sig !== mem.watchLastSnapshot) {
            mem.watchLastSnapshot = snap.sig;
            mem.watchLastChangeAt = now;
        }

        if (mem.watchPhase === 'idle') {
            const hasNewMsg = snap.msgCount > mem.watchBaselineCount;
            const hasTextChange = snap.latestText !== mem.watchBaselineText && snap.latestText.length >= CFG.watchMinChars;
            if (hasNewMsg || hasTextChange || snap.generating) {
                mem.watchPhase = 'loading';
                mem.watchLoadingStartedAt = now;
                mem.watchLastChangeAt = now;
            }
            return;
        }

        // phase === 'loading'：等待加载结束（不再生成 + 文本静止超过 watchQuietMs + 复制按钮就绪/增长）
        const quietElapsed = now - mem.watchLastChangeAt;
        const totalElapsed = now - mem.watchLoadingStartedAt;
        const readyToFinish =
            !snap.generating &&
            snap.latestText.length >= CFG.watchMinChars &&
            quietElapsed >= CFG.watchQuietMs;

        if (!readyToFinish && totalElapsed < CFG.watchMaxWaitMs) {
            return;
        }

        const doneFp = `${snap.msgCount}|${snap.latestText.length}|${snap.latestText.slice(-120)}`;
        if (doneFp === mem.watchLastDoneFingerprint && snap.copyCount <= mem.watchBaselineCopyCount) {
            resetWatchBaseline(snap);
            return;
        }

        mem.watchPhase = 'copying';
        try {
            await focusChatAndScrollBottom();
            // 再等一轮复制按钮渲染
            let btns = getAllCopyButtons();
            if (!btns.length) {
                await new Promise((r) => setTimeout(r, 400));
                btns = getAllCopyButtons();
            }
            const text = await clickLatestCopyButton(btns.length ? btns[btns.length - 1] : null);
            const body = await callClipboardServer(CFG.watchMode, `watch_done_${++mem.watchForwardedCount}`);
            mem.watchLastDoneFingerprint = doneFp;
            mem.lastStatus = `watch_${CFG.watchMode}:${body}`;
            toast(`对话加载结束，已自动复制并转发 (${body})`, 'ok');
            void text;
        } catch (err) {
            mem.lastStatus = `watch_err:${err.message}`;
            toast(`自动复制转发失败：${err.message}`, 'err');
        } finally {
            resetWatchBaseline(readConversationSnapshot());
            updateBadgeUI();
        }
    }

    function startWatchMode(announce = true) {
        if (mem.watchEnabled) {
            if (announce) toast('Alt+S 监控已在运行', 'ok');
            updateBadgeUI();
            return;
        }
        mem.watchEnabled = true;
        resetWatchBaseline(readConversationSnapshot());

        const root = document.body || document.documentElement;
        mem.watchObserver = new MutationObserver(onWatchDomMutation);
        mem.watchObserver.observe(root, {
            childList: true,
            subtree: true,
            characterData: true
        });

        mem.watchTimer = setInterval(tickWatchStateMachine, CFG.watchTickMs);
        updateBadgeUI();
        if (announce) {
            toast('Alt+S 监控已开启：检测新对话加载 -> 结束自动滚底复制转发', 'ok');
        }
    }

    function stopWatchMode(announce = true) {
        mem.watchEnabled = false;
        mem.watchPhase = 'idle';
        clearInterval(mem.watchTimer);
        mem.watchTimer = null;
        if (mem.watchObserver) {
            try { mem.watchObserver.disconnect(); } catch (_) {}
            mem.watchObserver = null;
        }
        updateBadgeUI();
        if (announce) {
            toast('Alt+S 监控已关闭', 'warn');
        }
    }

    function toggleWatchMode() {
        if (mem.watchEnabled) {
            stopWatchMode(true);
        } else {
            startWatchMode(true);
        }
    }

    // =========================================================================
    // 5. Relay 通信与豆包任务执行
    // =========================================================================
    function relayHeaders() {
        const h = { 'Content-Type': 'application/json' };
        if (CFG.relayToken) h['X-Relay-Token'] = CFG.relayToken;
        return h;
    }

    async function relayFetch(pathname, init = {}) {
        const headers = Object.assign({}, relayHeaders(), init.headers || {});
        const resp = await fetch(`${CFG.relayBase}${pathname}`, Object.assign({}, init, { headers }));
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
            throw new Error(data.error || `HTTP_${resp.status}`);
        }
        return data;
    }

    function findNewChatButton() {
        const candidates = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(isVisible);
        return candidates.find((el) => {
            const aria = (el.getAttribute('aria-label') || '').toLowerCase();
            const title = (el.getAttribute('title') || '').toLowerCase();
            const testId = (el.getAttribute('data-testid') || '').toLowerCase();
            const txt = (el.textContent || '').trim();
            return (
                txt === '新对话' ||
                txt === '新建对话' ||
                aria.includes('新对话') ||
                aria.includes('新建对话') ||
                aria.includes('new chat') ||
                title.includes('新对话') ||
                title.includes('new chat') ||
                testId.includes('new_chat') ||
                testId.includes('new-chat')
            );
        }) || null;
    }

    async function startNewConversationIfNeeded(task) {
        const shouldNew =
            task && task.newChat !== undefined
                ? !!task.newChat
                : CFG.autoNewChat && (!CFG.newChatWhenHasHistory || getAssistantMessages().length > 0);
        if (!shouldNew) return false;
        const btn = findNewChatButton();
        if (btn) {
            dispatchClick(btn);
        } else {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true }));
        }
        mem.newChatCount += 1;
        toast('已自动开启新对话', 'warn');
        await new Promise((r) => setTimeout(r, CFG.newChatSettleMs));
        return true;
    }

    function findInputBox() {
        const candidates = Array.from(
            document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')
        ).filter(isVisible);
        candidates.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
        return candidates[0] || null;
    }

    function setInputText(el, text) {
        dispatchClick(el);
        el.focus();
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) {
                desc.set.call(el, text);
            } else {
                el.value = text;
            }
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        if (!document.execCommand('insertText', false, text)) {
            el.textContent = text;
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        return true;
    }

    function findSendButton(inputEl) {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((btn) => {
            if (!isVisible(btn)) return false;
            const disabled = btn.disabled || btn.getAttribute('aria-disabled') === 'true';
            if (disabled) return false;
            const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
            const title = (btn.getAttribute('title') || '').toLowerCase();
            const testId = (btn.getAttribute('data-testid') || '').toLowerCase();
            const txt = (btn.textContent || '').trim();
            return (
                aria.includes('发送') ||
                aria.includes('send') ||
                title.includes('发送') ||
                title.includes('send') ||
                testId.includes('send') ||
                txt === '发送'
            );
        });
        if (btns.length) {
            btns.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
            return btns[0];
        }
        if (!inputEl) return null;
        const ir = inputEl.getBoundingClientRect();
        const near = Array.from(document.querySelectorAll('button, [role="button"]')).filter((btn) => {
            if (!isVisible(btn)) return false;
            const br = btn.getBoundingClientRect();
            return Math.abs(br.top - ir.top) < 120 && br.left >= ir.right - 140;
        });
        return near[0] || null;
    }

    async function waitForReplyCompleteByCopyBtn(prevBtnsSet, task) {
        const startedAt = Date.now();
        let lastRenewAt = Date.now();

        while (Date.now() - startedAt < CFG.replyTimeoutMs) {
            await new Promise((r) => setTimeout(r, 350));
            if (task.leaseId && Date.now() - lastRenewAt >= CFG.leaseRenewMs) {
                lastRenewAt = Date.now();
                relayFetch('/lease/renew', {
                    method: 'POST',
                    body: JSON.stringify({ id: task.id, leaseId: task.leaseId })
                }).catch(() => {});
            }
            const curBtns = getAllCopyButtons();
            if (!curBtns.length) continue;
            const latestBtn = curBtns[curBtns.length - 1];
            if (!prevBtnsSet.has(latestBtn)) {
                await focusChatAndScrollBottom();
                return await clickLatestCopyButton(latestBtn);
            }
        }
        throw new Error('REPLY_TIMEOUT');
    }

    async function executeDoubaoTask(task) {
        if (!task || !task.id || mem.busyTaskId) return;
        mem.busyTaskId = task.id;
        toast(`豆包执行任务 ${task.id}...`, 'warn');

        try {
            await startNewConversationIfNeeded(task);
            const prevBtnsSet = new Set(getAllCopyButtons());
            const inputEl = findInputBox();
            if (!inputEl) throw new Error('INPUT_NOT_FOUND');

            setInputText(inputEl, String(task.text || ''));
            await new Promise((r) => setTimeout(r, 250));

            const sendBtn = findSendButton(inputEl);
            if (sendBtn) {
                dispatchClick(sendBtn);
            } else {
                inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
            }
            releaseInputFocus();

            const reply = await waitForReplyCompleteByCopyBtn(prevBtnsSet, task);
            resetWatchBaseline(readConversationSnapshot());
            await relayFetch('/result', {
                method: 'POST',
                body: JSON.stringify({
                    id: task.id,
                    leaseId: task.leaseId,
                    reply
                })
            });
            mem.lastResultTaskId = task.id;
            toast(`豆包已回传结果：${task.id}`, 'ok');
        } catch (err) {
            await relayFetch('/result', {
                method: 'POST',
                body: JSON.stringify({
                    id: task.id,
                    leaseId: task.leaseId,
                    error: err.message || 'DOUBAO_EXEC_FAILED'
                })
            }).catch(() => {});
            toast(`豆包任务失败：${err.message}`, 'err');
        } finally {
            mem.busyTaskId = null;
            releaseInputFocus();
        }
    }

    async function claimAndRunDoubao() {
        if (!CFG.autoRelay || mem.busyTaskId) return;
        try {
            const q = `workerId=${encodeURIComponent(CFG.workerId)}&fgSend=0`;
            const data = await relayFetch(`/next?${q}`, { method: 'GET', cache: 'no-store' });
            const task = data.task;
            if (!task || task.target !== 'doubao') return;
            await executeDoubaoTask(task);
        } catch (_) {}
    }

    function connectRelaySSE() {
        if (!CFG.autoRelay) return;
        const tokenParam = CFG.relayToken ? `?token=${encodeURIComponent(CFG.relayToken)}` : '';
        const es = new EventSource(`${CFG.relayBase}/events${tokenParam}`);
        es.onopen = () => {
            mem.relayConnected = true;
        };
        es.addEventListener('command', (ev) => {
            try {
                const task = JSON.parse(ev.data || '{}');
                if (task && task.target === 'doubao' && !mem.busyTaskId) {
                    setTimeout(claimAndRunDoubao, 150);
                }
            } catch (_) {}
        });
        es.onerror = () => {
            mem.relayConnected = false;
        };
        setInterval(claimAndRunDoubao, CFG.pollIntervalMs);
    }

    // =========================================================================
    // 6. 快捷键绑定（Alt+A 手动滚底复制转发，Alt+S 监控开关）
    // =========================================================================
    function bindHotkeys() {
        window.addEventListener(
            'keydown',
            (e) => {
                if (!CFG.enableHotkeys) return;
                if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                const code = e.code || '';
                const key = (e.key || '').toLowerCase();
                const isAltA = code === 'KeyA' || key === 'a';
                const isAltS = code === 'KeyS' || key === 's';
                if (!isAltA && !isAltS) return;

                const now = Date.now();
                if (now - mem.lastHotkeyAt < CFG.hotkeyCooldownMs) return;
                mem.lastHotkeyAt = now;

                e.preventDefault();
                e.stopPropagation();

                if (isAltA) {
                    runCopyThenForward('raw', 'hotkey_alt_a');
                } else if (isAltS) {
                    toggleWatchMode();
                }
            },
            { capture: true }
        );
    }

    let watchBtnRef = null;

    function updateBadgeUI() {
        if (!watchBtnRef) return;
        const phaseLabel =
            !mem.watchEnabled
                ? '关'
                : mem.watchPhase === 'loading'
                  ? '加载中'
                  : mem.watchPhase === 'copying'
                    ? '复制中'
                    : '开';
        watchBtnRef.textContent = `Alt+S 监控:${phaseLabel}`;
        watchBtnRef.style.color = mem.watchEnabled ? '#86efac' : '#f4f4f5';
    }

    function mountBadge() {
        if (document.getElementById('pp-doubao-badge')) return;
        const badge = document.createElement('div');
        badge.id = 'pp-doubao-badge';
        Object.assign(badge.style, {
            position: 'fixed',
            top: '8px',
            right: '140px',
            zIndex: '2147483646',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '3px 9px',
            borderRadius: '999px',
            fontSize: '11px',
            background: 'rgba(24,24,27,0.9)',
            color: '#f4f4f5',
            border: '1px solid rgba(255,255,255,0.18)',
            userSelect: 'none'
        });

        const makeBtn = (label, title, onClick) => {
            const btn = document.createElement('span');
            btn.textContent = label;
            btn.title = title;
            btn.style.cursor = 'pointer';
            btn.style.padding = '1px 4px';
            btn.style.borderRadius = '6px';
            btn.onmouseenter = () => (btn.style.background = 'rgba(255,255,255,0.14)');
            btn.onmouseleave = () => (btn.style.background = 'transparent');
            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                onClick();
            };
            return btn;
        };

        const sep = () => {
            const s = document.createElement('span');
            s.textContent = '|';
            s.style.opacity = '0.35';
            return s;
        };

        watchBtnRef = makeBtn(
            'Alt+S 监控:关',
            '监控对话加载与结束：结束后自动滚底 -> 复制 -> 转发',
            toggleWatchMode
        );

        badge.appendChild(makeBtn('Alt+A 免清洗', '聚焦对话滚底 -> 复制 -> /ahk', () => runCopyThenForward('raw', 'badge_alt_a')));
        badge.appendChild(sep());
        badge.appendChild(watchBtnRef);

        document.documentElement.appendChild(badge);
        updateBadgeUI();
    }

    window.__ppDebugForward = () => ({ ...mem, ...CFG });
    window.__ppDoubaoRelay = {
        claimNow: claimAndRunDoubao,
        newChat: () => startNewConversationIfNeeded({ newChat: true }),
        rawAhk: () => runCopyThenForward('raw', 'api_alt_a'),
        startWatch: () => startWatchMode(true),
        stopWatch: () => stopWatchMode(true),
        toggleWatch: toggleWatchMode,
        setAuto: (v) => (CFG.autoRelay = !!v),
        setAutoNewChat: (v) => (CFG.autoNewChat = !!v),
        setHotkeys: (v) => (CFG.enableHotkeys = !!v)
    };

    function boot() {
        mountBadge();
        bindHotkeys();
        connectRelaySSE();
        if (CFG.watchAutoStart) {
            startWatchMode(false);
        }
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();