'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/../userscript/百度网盘AI图文笔记全自动.user.js', 'utf8');
const folder = '/嵌入式ssp/Git零基础实战';
const origin = 'https://pan.baidu.com';

function storage(seed = {}) {
  const values = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]));
  return {
    values,
    api: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
  };
}

function documentWithPanel(extra = {}) {
  const status = { textContent: '' };
  const button = { textContent: '', style: {}, onclick: null };
  const listeners = {};
  return {
    status,
    button,
    listeners,
    api: {
      readyState: 'complete', documentElement: {}, hidden: false,
      addEventListener: (type, callback) => { (listeners[type] ||= []).push(callback); },
      body: { innerText: '', appendChild() {} },
      createElement: () => ({ style: {}, querySelector: (selector) =>
        selector === '#baai-note-status' ? status : button }),
      querySelector: (selector) => extra[selector] || null,
      querySelectorAll: (selector) => extra[selector] || [],
    },
  };
}

class FakeMutationObserver {
  static instances = [];
  constructor(callback) { this.callback = callback; FakeMutationObserver.instances.push(this); }
  observe() {}
  disconnect() {}
}

async function collectionUsesCurrentFolder() {
  const doc = documentWithPanel();
  const store = storage();
  const requested = [];
  const location = { pathname: '/disk/main', search: '', hash: '#/index?category=all',
    origin, href: origin + '/disk/main#/index?category=all' };
  const files = Array.from({ length: 48 }, (_, index) => ({
    isdir: 0, server_filename: `${index + 1}. 视频.mp4`,
    path: `${folder}/${index + 1}. 视频.mp4`,
  }));
  const window = { addEventListener() {} };
  window.parent = window;
  vm.runInNewContext(source, {
    document: doc.api, location, window, localStorage: store.api, URLSearchParams,
    fetch: async (url) => {
      const dir = new URL(url, origin).searchParams.get('dir');
      requested.push(dir);
      return { ok: true, json: async () => ({ errno: 0, list: dir === folder ? files : [] }) };
    },
  });
  location.hash = '#/index?category=all&path=' + encodeURIComponent(folder);
  await doc.button.onclick();
  assert.equal(requested[0], folder);
  assert.match(doc.status.textContent, /已找到 48 个视频/);
  assert.equal(JSON.parse(store.values.get('baai_notes_batch_v2')).length, 48);
}

async function exportAndReturn(success, silent = false, minimized = false,
  generate = false, menuNeverVisible = false, spacedPdf = false) {
  const name = spacedPdf ? '436：2RV1126的SDK介绍.mp4' :
    '10.3 发起一个私人项目.mp4';
  const item = { name, dir: folder, path: folder + '/' + name };
  const homeUrl = origin + '/disk/main#/index?category=all&path=' + encodeURIComponent(folder);
  const store = storage({
    baai_notes_current_v2: item,
    baai_notes_batch_v2: [item],
    baai_notes_queue_v2: [],
    baai_notes_home_v2: homeUrl,
  });
  const frameUrl = origin + '/fcb/videoedit?path=' +
    encodeURIComponent('/来自：AI笔记/' + name.replace(/\.mp4$/, '') + '_笔记.fcb');
  let onMessage;
  let onFrameMessage;
  const frameWindow = {
    addEventListener: (type, callback) => {
      if (type === 'message') onFrameMessage = callback;
    },
    postMessage: (data) => queueMicrotask(() => onFrameMessage?.({ source: frameWindow.parent, data })),
  };
  frameWindow.parent = { postMessage: (data) =>
    queueMicrotask(() => onMessage?.({ source: frameWindow, origin, data })) };
  const tab = { textContent: '笔记', click() {} };
  const frame = { src: frameUrl, contentWindow: frameWindow };
  let pauses = 0;
  class Media {
    constructor(tagName) {
      this.tagName = tagName;
      this.autoplay = true;
      this.paused = false;
      this.nativePlays = 0;
    }
    pause() { this.paused = true; pauses++; }
    play() { this.nativePlays++; return Promise.resolve(); }
  }
  const video = new Media('VIDEO');
  const parentDoc = documentWithPanel({
    video: [video],
    '.vp-tabs__header-item': [tab],
    '#noteIframe, iframe.vp-note-iframe__view': frame,
  });
  parentDoc.api.hidden = minimized;
  const parentLocation = { pathname: '/pfile/video', search: '?path=' + encodeURIComponent(item.path),
    origin, href: origin + '/pfile/video?path=' + encodeURIComponent(item.path) };
  let cloudClicks = 0;
  const queriedDirs = [];
  const parentWindow = { addEventListener: (type, callback) => {
    if (type === 'message') onMessage = callback;
  } };
  parentWindow.parent = parentWindow;
  const timers = [];
  let clock = 0;
  const FakeDate = class extends Date { static now() { return clock; } };
  vm.runInNewContext(source, {
    document: parentDoc.api, location: parentLocation, window: parentWindow,
    localStorage: store.api, URLSearchParams, URL, Date: FakeDate,
    MutationObserver: FakeMutationObserver, HTMLMediaElement: Media,
    fetch: async (url) => {
      const dir = new URL(url, origin).searchParams.get('dir');
      queriedDirs.push(dir);
      return { ok: true, json: async () => ({ errno: 0,
      list: success && cloudClicks && dir.startsWith('/来自：AI笔记/') ? [{ server_filename: spacedPdf ?
        '436: 2RV1126的SDK介绍_笔记.pdf' : '10.3 发起一个私人项目_笔记.pdf',
        path: '/来自：AI笔记/' + (spacedPdf ?
          '436: 2RV1126的SDK介绍_笔记.pdf' : '10.3 发起一个私人项目_笔记.pdf') }] : [] }) };
    },
    setTimeout: (callback, ms) => ms === 5000 ? queueMicrotask(() => {
      clock += ms; callback();
    }) :
      timers.push({ callback, ms }),
  });
  assert.equal(video.paused, true);
  assert.equal(video.autoplay, false);
  video.paused = false;
  await video.play();
  assert.equal(video.nativePlays, 0);
  const audio = new Media('AUDIO');
  await audio.play();
  assert.equal(audio.nativePlays, 1);
  video.paused = false;
  parentDoc.listeners.play[0]({ target: video });
  assert.equal(pauses, 3);
  const addedVideo = { tagName: 'VIDEO', autoplay: true, paused: false,
    pause() { this.paused = true; } };
  FakeMutationObserver.instances.at(-1).callback([
    { type: 'childList', addedNodes: [addedVideo] }
  ]);
  assert.equal(addedVideo.paused, true);
  assert.equal(addedVideo.autoplay, false);
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.equal(typeof onMessage, 'function');
  assert.equal(parentLocation.href.startsWith(origin + '/pfile/video'), true);
  assert.equal(store.values.has('baai_notes_results_v2'), false);
  if (silent) {
    timers.find((timer) => timer.ms === 45000).callback();
    if (minimized) {
      assert.equal(store.values.has('baai_notes_results_v2'), false);
      parentDoc.api.hidden = false;
      timers.find((timer) => timer.ms === 30000).callback();
    }
    const result = JSON.parse(store.values.get('baai_notes_results_v2'))[item.path];
    assert.match(result.error, /笔记页脚本未启动/);
    assert.equal(parentLocation.href, homeUrl);
    return;
  }

  let localClicks = 0;
  let menuVisible = false;
  const menu = { parentElement: null };
  const node = (text, parentElement = null) => ({
    textContent: text, parentElement,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 20, height: 20 }),
    dispatchEvent() {}, click() {},
  });
  const trigger = node('导出');
  trigger.click = () => { if (!menuNeverVisible) menuVisible = true; };
  const aiTab = node('AI笔记');
  const cloud = node('导出到网盘', menu);
  cloud.click = () => { cloudClicks++; };
  const local = node('导出到本地', menu);
  local.click = () => { localClicks++; };
  const noteBody = '一、发起私人项目。\n' +
    '正文介绍了 GitHub 私有仓库的创建步骤。'.repeat(20);
  const editor = { innerText: generate ? '' : noteBody };
  const generateButton = node('图文笔记');
  generateButton.click = () => queueMicrotask(() => {
    editor.innerText = noteBody;
    frameDoc.api.body.innerText = noteBody;
    FakeMutationObserver.instances.at(-1).callback();
  });
  const frameDoc = documentWithPanel({
    '.label.label-hover': [trigger],
    '*': [aiTab, trigger, cloud, local, ...(generate ? [generateButton] : [])],
    '[contenteditable="true"],.ProseMirror,#canvas-container,[class*="canvas-container"]': [editor],
  });
  frameDoc.api.body.innerText = editor.innerText;
  frameDoc.api.hidden = minimized;
  const frameLocation = { pathname: '/fcb/videoedit',
    search: '?' + frameUrl.split('?')[1], origin };
  vm.runInNewContext(source, {
    document: frameDoc.api, location: frameLocation, window: frameWindow,
    localStorage: store.api, URLSearchParams,
    MutationObserver: FakeMutationObserver, clearTimeout: () => {},
    getComputedStyle: (element) => ({ display: 'block', opacity: 1,
      visibility: (element === cloud || element === menu) && !menuVisible ? 'hidden' : 'visible' }),
    PointerEvent: class {}, MouseEvent: class {},
    fetch: () => { throw new Error('笔记 iframe 不应直接查询网盘'); },
    setTimeout: (callback, ms) => { if (ms !== 600000) queueMicrotask(callback); },
  });
  for (let i = 0; i < 25; i++) await new Promise(setImmediate);
  const result = JSON.parse(store.values.get('baai_notes_results_v2'))[item.path];
  assert.equal(queriedDirs.includes(folder), false);
  assert.equal(cloudClicks, menuNeverVisible ? 0 : 1);
  assert.equal(localClicks, 0);
  assert.equal(parentLocation.href, homeUrl);
  if (menuNeverVisible) {
    assert.match(result.error, /未出现可点击/);
    return;
  }
  if (success) assert.match(result.pdf, /_笔记\.pdf$/);
  else assert.match(result.error, /未确认 PDF 文件/);
}

(async () => {
  assert.doesNotMatch(source, /clickTab\('课件'\)|clickTab\('文稿'\)|GM_download/);
  await collectionUsesCurrentFolder();
  await exportAndReturn(true);
  await exportAndReturn(false);
  await exportAndReturn(false, true);
  await exportAndReturn(true, false, true);
  await exportAndReturn(true, false, true, true);
  await exportAndReturn(true, false, false, false, false, true);
  await exportAndReturn(false, false, false, false, true);
  await exportAndReturn(false, true, true);
  console.log('48 个视频收集、暂停视频、后台导出、失败记录、末项返回目录：通过');
})().catch((error) => { console.error(error); process.exitCode = 1; });
