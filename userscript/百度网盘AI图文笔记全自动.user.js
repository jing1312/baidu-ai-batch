// ==UserScript==
// @name         百度网盘 AI 图文笔记批量生成
// @namespace    https://github.com/jing1312/baidu-ai-batch
// @version      2.3.0
// @description  暂停视频，逐个生成 AI 图文笔记并导出 PDF 到百度网盘
// @match        https://pan.baidu.com/disk/*
// @match        https://pan.baidu.com/pfile/video*
// @match        https://pan.baidu.com/fcb/videoedit*
// @grant        none
// @sandbox      raw
// @run-at       document-start
// @license      MIT
// ==/UserScript==

(() => {
  'use strict';

  const QUEUE = 'baai_notes_queue_v2';
  const BATCH = 'baai_notes_batch_v2';
  const CURRENT = 'baai_notes_current_v2';
  const RESULTS = 'baai_notes_results_v2';
  const HOME = 'baai_notes_home_v2';
  const MESSAGE = 'baai-notes-v2';
  const VIDEO = /\.(mp4|mkv|mov|avi)$/i;
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const get = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  };
  const set = (key, value) => localStorage.setItem(key, JSON.stringify(value));

  let panel;
  let activeItem;
  function show(message, button, action) {
    if (window.parent !== window) {
      window.parent.postMessage({ source: MESSAGE, type: 'status',
        path: activeItem?.path, message }, '*');
      return;
    }
    if (!panel) {
      panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;' +
        (location.pathname.startsWith('/pfile/video') ? 'left:16px;top:70px;' :
          'right:16px;bottom:16px;') + 'z-index:99999;width:280px;' +
        'padding:12px 14px;background:white;color:#222;border:1px solid #ddd;border-radius:8px;' +
        'box-shadow:0 4px 16px #0003;font:13px/1.6 system-ui,"Microsoft YaHei",sans-serif';
      panel.innerHTML = '<b>百度网盘 AI 图文笔记</b>' +
        '<div id="baai-note-status" style="white-space:pre-wrap;margin:8px 0"></div>' +
        '<button id="baai-note-button" style="width:100%;padding:7px;border:0;border-radius:5px;' +
        'background:#306cff;color:white;cursor:pointer"></button>';
      document.body.appendChild(panel);
    }
    panel.querySelector('#baai-note-status').textContent = message;
    const control = panel.querySelector('#baai-note-button');
    control.textContent = button || '';
    control.style.display = button ? '' : 'none';
    control.onclick = action || null;
  }

  function preventPlayback() {
    const originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this.tagName === 'VIDEO') {
        if (this.autoplay) this.autoplay = false;
        if (!this.paused) this.pause();
        return Promise.resolve();
      }
      return originalPlay.apply(this, args);
    };
    const pause = (video) => {
      if (video?.tagName !== 'VIDEO') return;
      if (video.autoplay) video.autoplay = false;
      if (!video.paused) video.pause();
    };
    const scan = () => $$('video').forEach(pause);
    document.addEventListener('play', (event) => pause(event.target), true);
    document.addEventListener('playing', (event) => pause(event.target), true);
    document.addEventListener('visibilitychange', scan);
    const watch = () => {
      new MutationObserver((changes) => {
        for (const change of changes) {
          if (change.type === 'attributes') { pause(change.target); continue; }
          for (const node of change.addedNodes) {
            pause(node);
            node.querySelectorAll?.('video').forEach(pause);
          }
        }
      }).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['autoplay']
      });
      scan();
    };
    if (document.documentElement) watch();
    else document.addEventListener('DOMContentLoaded', watch, { once: true });
  }

  function currentDir() {
    const hashQuery = location.hash.split('?')[1] || '';
    return new URLSearchParams(hashQuery).get('path') ||
      new URLSearchParams(location.search).get('dir') || '/';
  }

  async function listFiles(dir) {
    const files = [];
    for (let page = 1; page <= 20; page++) {
      const response = await fetch('/api/list?dir=' + encodeURIComponent(dir) +
        '&order=name&desc=0&web=1&page=' + page + '&num=200&t=' + Date.now(),
      { credentials: 'include', cache: 'no-store' });
      if (!response.ok) throw new Error('文件列表请求失败：HTTP ' + response.status);
      const data = await response.json();
      if (data.errno !== 0 || !Array.isArray(data.list)) {
        throw new Error('文件列表返回异常：' + (data.errno ?? '无列表'));
      }
      files.push(...data.list);
      if (data.list.length < 200) break;
    }
    return files;
  }

  function matchesPdf(filename, videoName) {
    const normalize = (name) => name.normalize('NFKC').replace(/\s+/g, '');
    const base = normalize(videoName.replace(VIDEO, ''));
    const target = normalize(filename);
    const at = target.indexOf(base);
    return at !== -1 && !/\d/.test(target[at - 1] || '') &&
      !/\d/.test(target[at + base.length] || '') && /\.pdf$/i.test(target);
  }

  async function findPdf(item, noteDir = '/来自：AI笔记/') {
    const root = '/来自：AI笔记/';
    for (const dir of new Set([noteDir.startsWith(root) ? noteDir : root, root])) {
      if (!dir) continue;
      try {
        const found = (await listFiles(dir)).find((file) =>
          matchesPdf(file.server_filename || '', item.name));
        if (found) return found.path || dir + found.server_filename;
      } catch { /* 尚未创建的笔记目录由后续生成流程处理 */ }
    }
    return '';
  }

  function finish(item, pdf, error) {
    if (window.parent !== window) {
      window.parent.postMessage({ source: MESSAGE, type: 'result',
        path: item.path, pdf, error }, '*');
      return;
    }
    const results = get(RESULTS, {});
    results[item.path] = pdf ? { pdf } : { error };
    set(RESULTS, results);
    nextVideo();
  }

  function summary() {
    const batch = get(BATCH, []);
    const results = get(RESULTS, {});
    const ok = batch.filter((item) => results[item.path]?.pdf).length;
    const failed = batch.filter((item) => !results[item.path]?.pdf);
    return '已处理 ' + batch.length + ' 个视频；笔记 PDF 成功 ' + ok +
      ' 个，未成功 ' + failed.length + ' 个。' +
      (failed.length ? '\n例如：' + failed[0].name + '\n原因：' +
        (results[failed[0].path]?.error || '尚未处理') : '');
  }

  function nextVideo() {
    const queue = get(QUEUE, []);
    const results = get(RESULTS, {});
    while (queue.length) {
      const item = queue.shift();
      set(QUEUE, queue);
      if (results[item.path]?.pdf) continue;
      set(CURRENT, item);
      show('正在打开：' + item.name);
      location.href = location.origin + '/pfile/video?path=' +
        encodeURIComponent(item.path) + '&theme=light&view_from=personal_file&from=home';
      return;
    }
    localStorage.removeItem(CURRENT);
    const homeUrl = get(HOME, '');
    if (homeUrl && location.href !== homeUrl) {
      location.href = homeUrl;
      return;
    }
    show(summary(), '重新收集本目录视频', collect);
  }

  function home() {
    const completed = get(BATCH, []).length && !get(CURRENT, null) &&
      !get(QUEUE, []).length;
    show(completed ? summary() : '当前目录：' + currentDir(),
      '收集本目录视频', collect);
    window.addEventListener('hashchange', () =>
      show('当前目录：' + currentDir(), '收集本目录视频', collect));
  }

  async function collect() {
    const dir = currentDir(); // 点击时读取；网盘切换文件夹不会重新加载页面
    show('正在读取：' + dir);
    try {
      const files = await listFiles(dir);
      const videos = files.filter((file) => !file.isdir && VIDEO.test(file.server_filename || ''));
      if (!videos.length) {
        show('目录：' + dir + '\n接口返回 ' + files.length + ' 个文件，但没有视频。',
          '重新收集', collect);
        return;
      }
      const batch = videos.map((file) => ({
        name: file.server_filename,
        dir,
        path: file.path || (dir.replace(/\/$/, '') + '/' + file.server_filename)
      }));
      set(BATCH, batch);
      set(QUEUE, batch);
      set(RESULTS, {});
      set(HOME, location.href);
      show('已找到 ' + batch.length + ' 个视频。\n仅生成 AI 图文笔记并保存 PDF 到网盘。',
        '开始自动处理', nextVideo);
    } catch (error) {
      show('读取失败：' + error.message + '\n目录：' + dir, '重试', collect);
    }
  }

  async function clickTab(label) {
    for (let i = 0; i < 40; i++) {
      const tab = $$('.vp-tabs__header-item').find((x) => x.textContent.trim() === label);
      if (tab) { tab.click(); return true; }
      await sleep(500);
    }
    return false;
  }

  async function videoPage() {
    const item = get(CURRENT, null);
    if (!item) return;
    show('视频：' + item.name + '\n正在检查已有笔记 PDF…');
    try {
      const existing = await findPdf(item);
      if (existing) {
        finish(item, existing, '');
        return;
      }
      let completed = false;
      let seenEditor = false;
      let verifying = false;
      let frame;
      const failIfVisible = (delay, shouldFail, message) => {
        const deadline = Date.now() + Math.max(delay * 2, 600000);
        setTimeout(function check() {
          if (completed || !shouldFail()) return;
          if (document.hidden && Date.now() < deadline) {
            setTimeout(check, 30000);
            return;
          }
          completed = true;
          finish(item, '', message);
        }, delay);
      };
      window.addEventListener('message', (event) => {
        const data = event.data;
        if (event.source !== frame?.contentWindow || data?.source !== MESSAGE ||
          completed) return;
        if (data.type === 'ready') {
          seenEditor = true;
          frame.contentWindow.postMessage({ source: MESSAGE, type: 'start', item }, '*');
          return;
        }
        if (data.path !== item.path) return;
        if (data.type === 'status') {
          seenEditor = true;
          show('视频：' + item.name + '\n' + data.message);
        } else if (data.type === 'exported' && !verifying) {
          verifying = true;
          const editorPath = new URL(frame.src).searchParams.get('path') || '';
          const noteDir = editorPath.slice(0, editorPath.lastIndexOf('/') + 1) ||
            '/来自：AI笔记/';
          (async () => {
            let pdf = '';
            const deadline = Date.now() + 300000;
            do {
              pdf = await findPdf(item, noteDir);
              if (!pdf && Date.now() < deadline) await sleep(5000);
              else break;
            } while (true);
            if (!completed) {
              completed = true;
              finish(item, pdf, pdf ? '' : '已点击导出到网盘，但未确认 PDF 文件');
            }
          })();
        } else if (data.type === 'result') {
          completed = true;
          finish(item, data.pdf, data.error);
        }
      });
      if (!await clickTab('笔记')) throw new Error('未出现“笔记”标签');
      for (let i = 0; i < 60; i++) {
        frame = document.querySelector('#noteIframe, iframe.vp-note-iframe__view') ||
          $$('iframe').find((x) => x.src.includes('/fcb/videoedit'));
        if (frame?.src) break;
        await sleep(500);
      }
      if (!frame?.src) throw new Error('未找到 AI 笔记编辑器');
      const editorUrl = new URL(frame.src);
      if (editorUrl.origin !== location.origin ||
        !editorUrl.pathname.startsWith('/fcb/videoedit')) {
        throw new Error('笔记编辑器地址不符合预期');
      }
      frame.contentWindow?.postMessage({ source: MESSAGE, type: 'start', item }, '*');
      failIfVisible(45000, () => !seenEditor,
        '笔记页脚本未启动；请确认油猴允许在 iframe 中运行');
      failIfVisible(900000, () => !verifying, '笔记生成或导出超时');
    } catch (error) {
      finish(item, '', error.message);
    }
  }

  function exactText(text, visibleOnly = true) {
    return $$('*').reverse().find((element) => {
      if ((element.textContent || '').replace(/\s+/g, '') !== text) return false;
      if (!visibleOnly) return true;
      if (!element.getClientRects().length) return false;
      for (let parent = element; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      }
      return true;
    });
  }

  function noteText() {
    return $$('[contenteditable="true"],.ProseMirror,#canvas-container,[class*="canvas-container"]')
      .map((element) => (element.innerText || '').trim())
      .sort((a, b) => b.length - a.length)[0] || '';
  }

  function waitForNote() {
    return new Promise((resolve, reject) => {
      let previous = '';
      let stableTimer;
      let timeoutTimer;
      const deadline = Date.now() + 1800000;
      const generating = () => /正在生成|生成中/.test(document.body.innerText);
      const observer = new MutationObserver(check);
      const stop = () => {
        observer.disconnect();
        clearTimeout(stableTimer);
        clearTimeout(timeoutTimer);
      };
      function check() {
        const content = noteText();
        if (content.length < 200 || generating()) {
          previous = '';
          clearTimeout(stableTimer);
          return;
        }
        if (content === previous) return;
        previous = content;
        clearTimeout(stableTimer);
        stableTimer = setTimeout(() => {
          if (noteText() === content && !generating()) { stop(); resolve(); }
          else check();
        }, 8000);
      }
      function timeout() {
        if (document.hidden && Date.now() < deadline) {
          timeoutTimer = setTimeout(timeout, 60000);
          return;
        }
        stop();
        reject(new Error('等待 AI 图文笔记超时'));
      }
      observer.observe(document.documentElement, {
        childList: true, subtree: true, characterData: true
      });
      timeoutTimer = setTimeout(timeout, 600000);
      check();
    });
  }

  async function exportToCloud() {
    const trigger = $$('.label.label-hover').find((element) =>
      element.textContent.replace(/\s+/g, '') === '导出' &&
      element.getClientRects().length) ||
      exactText('导出')?.closest('.label');
    if (!trigger) throw new Error('未找到笔记“导出”入口');
    const rect = trigger.getBoundingClientRect();
    const options = { bubbles: true, clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2 };
    for (const type of ['pointerover', 'pointerenter', 'pointermove',
      'mouseover', 'mouseenter', 'mousemove']) {
      trigger.dispatchEvent(type.startsWith('pointer')
        ? new PointerEvent(type, options)
        : new MouseEvent(type, options));
    }
    let action;
    for (let i = 0; i < 20 && !action; i++) {
      action = exactText('导出到网盘');
      if (!action) await sleep(250);
    }
    if (!action) {
      trigger.click();
      for (let i = 0; i < 20 && !action; i++) {
        action = exactText('导出到网盘');
        if (!action) await sleep(250);
      }
    }
    if (!action) throw new Error('未出现可点击的“导出到网盘”菜单');
    action.click();
  }

  async function processNote(item) {
    activeItem = item;
    const editorPath = new URLSearchParams(location.search).get('path') || '';
    if (!editorPath.includes(item.name.replace(VIDEO, ''))) {
      finish(item, '', '笔记编辑器与当前视频不匹配');
      return;
    }
    show('笔记：' + item.name + '\n正在等待 AI 生成…');
    try {
      let aiTab;
      for (let i = 0; i < 60 && !aiTab; i++) {
        aiTab = exactText('AI笔记');
        if (!aiTab) await sleep(500);
      }
      if (!aiTab) throw new Error('未找到“AI笔记”页面');
      aiTab.click();
      await sleep(500);
      let content = noteText();
      if (content.length < 200) {
        let button;
        for (let i = 0; i < 60 && !button; i++) {
          button = exactText('图文笔记');
          if (!button) await sleep(500);
        }
        if (!button) throw new Error('未找到“图文笔记”生成入口');
        button.click();
        show('已选择图文笔记，等待 AI 生成正文…');
      }
      await waitForNote();
      show('笔记已生成，正在导出 PDF 到网盘…');
      await exportToCloud();
      show('已点击“导出到网盘”，等待视频页确认 PDF…');
      window.parent.postMessage({ source: MESSAGE, type: 'exported',
        path: item.path }, '*');
    } catch (error) {
      finish(item, '', error.message);
    }
  }

  function notePage() {
    if (window.parent === window) return;
    let started = false;
    window.addEventListener('message', (event) => {
      if (started || event.source !== window.parent ||
        event.data?.source !== MESSAGE || event.data.type !== 'start') return;
      started = true;
      processNote(event.data.item);
    });
    window.parent.postMessage({ source: MESSAGE, type: 'ready' }, '*');
  }

  if (location.pathname.startsWith('/pfile/video') &&
    new URLSearchParams(location.search).get('path') === get(CURRENT, null)?.path) {
    preventPlayback();
  }
  const start = () => {
    if (location.pathname.startsWith('/disk/')) home();
    else if (location.pathname.startsWith('/pfile/video')) videoPage();
    else if (location.pathname.startsWith('/fcb/videoedit')) notePage();
  };
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
