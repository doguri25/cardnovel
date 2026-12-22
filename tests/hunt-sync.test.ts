// Drive sync, the desktop updater, narration, Canva 마감 returns and the Canva picture host check.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI, Drive and Canva calls replaced.
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError, type SpeechAudio } from '../src/ai/providers';
import type { App } from '../src/app';
import type { DriveFile } from '../src/drive';
import { DEFAULTS, directionSig, newWork, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
  drawCard: null as null | ((w: { id: string; cards: { id: string; text: string; scene: string }[] }, i: number, variant?: string) => Promise<{ img?: string; svg?: string }>),
  confirm: null as null | (() => Promise<boolean>),
  speech: null as null | ((req: { text: string }) => Promise<unknown>),
  /** a Drive that is connected and holds these files; uploads are recorded instead of sent */
  drive: null as null | { files: { id: string; name: string; modifiedTime: string; appProperties?: Record<string, string> }[]; uploads: { workId: string; fileId: string | null }[] },
  fetchFinished: null as null | ((w: { id: string }, designId: string) => Promise<string[]>),
}));

vi.mock('../src/ai/providers', async (orig) => {
  const m = await orig<typeof import('../src/ai/providers')>();
  return {
    ...m,
    generateJSON: (req: Parameters<typeof m.generateJSON>[0]) => (hooks.generateJSON ? hooks.generateJSON(req) : m.generateJSON(req)),
    generateSpeech: (req: Parameters<typeof m.generateSpeech>[0]) => (hooks.speech ? hooks.speech(req) as Promise<SpeechAudio> : m.generateSpeech(req)),
    listModels: async () => ({ text: [], image: [] }),
  };
});
vi.mock('../src/ai/compose', async (orig) => {
  const m = await orig<typeof import('../src/ai/compose')>();
  return { ...m, drawCard: (...a: Parameters<typeof m.drawCard>) => (hooks.drawCard ? hooks.drawCard(a[0], a[1], a[5]) : m.drawCard(...a)) };
});
vi.mock('../src/ui/dom', async (orig) => {
  const m = await orig<typeof import('../src/ui/dom')>();
  return { ...m, confirmBox: async () => (hooks.confirm ? hooks.confirm() : true) };
});
vi.mock('../src/drive', async (orig) => {
  const m = await orig<typeof import('../src/drive')>();
  return {
    ...m,
    connected: () => (hooks.drive ? true : m.connected()),
    listBackups: () => (hooks.drive ? Promise.resolve(hooks.drive.files as DriveFile[]) : m.listBackups()),
    uploadWork: (w: Work, f: DriveFile | null) => {
      if (!hooks.drive) return m.uploadWork(w, f);
      hooks.drive.uploads.push({ workId: w.id, fileId: f?.id ?? null });
      return Promise.resolve(f ?? ({ id: 'NEW', name: '', modifiedTime: '' } as DriveFile));
    },
  };
});
vi.mock('../src/canva-finish', async (orig) => {
  const m = await orig<typeof import('../src/canva-finish')>();
  return { ...m, fetchFinished: (...a: Parameters<typeof m.fetchFinished>) => (hooks.fetchFinished ? hooks.fetchFinished(a[0], a[1]) : m.fetchFinished(...a)) };
});

// longer than until()'s own limit, so a test that waits in vain ends (and puts its stand-ins back) before the next one starts
vi.setConfig({ testTimeout: 30000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(15); }
}

/** A work with words and up-to-date scenes on every card, drawn with Claude SVG. */
function storyWork(name = '테스트'): Work {
  const w = newWork(DEFAULTS);
  w.id = name + Math.random().toString(36).slice(2, 8);
  w.textAI = { provider: 'anthropic', model: 'claude-test' };
  w.imageAI = { provider: 'claude', model: 'claude-test' };
  w.cards.forEach((c, i) => {
    if (c.kind === 'cover') c.title = `${name} 제목`;
    c.text = c.kind === 'outro' ? '다음 이야기도 기대해 주세요' : `${name} ${i + 1}번째 장면. 지수는 낡은 엘리베이터 앞에서 오래 망설였다.`;
    c.scene = `Scene ${i + 1}`;
    c.sceneFor = c.text;
  });
  w.style.directedFor = directionSig(w); // and 연출 정리 already done for these words
  return w;
}

/* ================= the app ================= */
function installDom() {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>')).replace(/<script[^>]*><\/script>/g, '');
  const noop = () => undefined;
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern') return () => ({ addColorStop: noop });
      if (k === 'getImageData' || k === 'createImageData') return (w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(4 * w * h) });
      if (k === 'canvas') return { width: 1080, height: 1080 };
      return noop;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  proto.getContext = () => ctx;
  proto.toDataURL = () => 'data:image/jpeg;base64,AAAA';
  proto.toBlob = (cb: (b: Blob) => void) => cb(new Blob(['x']));
  (Element.prototype as unknown as Record<string, unknown>).scrollIntoView = noop;
  (Element.prototype as unknown as Record<string, unknown>).scrollTo = noop;
  let blobs = 0;
  (URL as unknown as Record<string, unknown>).createObjectURL = () => `blob:test/${++blobs}`;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = noop;
  const win = window as unknown as Record<string, unknown>;
  win.scrollTo = noop;
  win.matchMedia = (q: string) => ({ matches: false, media: q, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop });
  win.open = () => null;
  vi.stubGlobal('fetch', async () => new Response('{"error":"offline in tests"}', { status: 500 }));
  class FakeImage {
    onload: (() => void) | null = null; onerror: (() => void) | null = null;
    naturalWidth = 1080; naturalHeight = 1080; width = 1080; height = 1080; private s = '';
    set src(v: string) { this.s = v; setTimeout(() => this.onload?.(), 0); }
    get src() { return this.s; }
    decode() { return Promise.resolve(); }
    addEventListener() { /* not used */ }
  }
  vi.stubGlobal('Image', FakeImage);
}

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const cur = (): Work => window.__cardnovel!.work();
const row = (i: number) => document.querySelector<HTMLElement>(`.card-row[data-i="${i}"]`)!;
const type = (i: number, text: string) => {
  const ta = row(i).querySelector<HTMLTextAreaElement>('textarea[data-f="text"]')!;
  ta.value = text;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
};
let store: typeof import('../src/store');

/** Opens `w` from the library, the way the writer does. `meanwhile` runs right after 「열기」 is clicked. */
async function openFromLibrary(w: Work, meanwhile?: () => void): Promise<Work> {
  await store.works.put(w);
  el('btnLibrary').click();
  const sel = `.work[data-id="${w.id}"] [data-a="open"]`;
  await until(() => !!document.querySelector(sel));
  document.querySelector<HTMLButtonElement>(sel)!.click();
  meanwhile?.();
  await until(() => cur().id === w.id && el('modal').hidden);
  return cur();
}

/** The work open when the app starts: Drive has a copy of it changed on another device while it was changed here too. */
const A = storyWork('A');
A.updatedAt = 200;
const pages = (tag: string) => Array.from({ length: 20 }, (_, i) => `data:image/jpeg;base64,${tag}${i}`);
const finishedCalls: string[] = [];

beforeAll(async () => {
  installDom();
  const { saveSettings, DEFAULT_SETTINGS } = await import('../src/settings');
  await saveSettings({
    ...DEFAULT_SETTINGS,
    keys: { ...DEFAULT_SETTINGS.keys, anthropic: 'sk-ant-test' },
    models: { ...DEFAULT_SETTINGS.models, anthropic: 'claude-test' },
    imageAI: { provider: 'claude', model: 'claude-test' },
    googleClientId: '1234-abc.apps.googleusercontent.com',
  });
  store = await import('../src/store');
  await store.works.put(A);
  await store.kv.set('currentId', A.id);
  await store.kv.set('drive.linked', true);
  await store.kv.set('drive.synced', { [A.id]: 100 });
  hooks.drive = { files: [{ id: 'FILE_A', name: 'A.cardnovel.json', modifiedTime: new Date().toISOString(), appProperties: { app: 'cardnovel', cardnovelId: A.id, updatedAt: '300' } }], uploads: [] };
  hooks.fetchFinished = async (_w, designId) => { finishedCalls.push(designId); return pages('F'); };
  // Canva's Return for a work sent from another browser (or the Home-Screen app), which this browser does not have
  history.replaceState(null, '', '/?canva=return&design=DESIGN_OF_X&state=' + encodeURIComponent('missingX123~finish'));
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
  // the Drive check runs once the Canva landing is handled
  await until(() => !el('syncBar').hidden);
}, 30000);

/* ================= Canva 마감 Return ================= */
describe('Canva 마감 Return for a work this browser does not have', () => {
  it('leaves the open work alone instead of putting that design into it', async () => {
    await sleep(100);
    expect(cur().id).toBe(A.id);
    expect(finishedCalls).toEqual([]);
    expect(cur().finished).toBeUndefined();
    expect((await store.works.get(A.id))?.finished).toBeUndefined();
  });
});

/* ================= Drive: the bar about one work ================= */
describe('the Drive bar about one work', () => {
  it('goes away when another work is opened, so 「이 기기 것 유지」 cannot put that work on the first one’s Drive file', async () => {
    expect(el('syncBar').textContent).toContain('모두 고쳤어요');
    const B = await openFromLibrary(storyWork('B'));
    expect(el('syncBar').hidden).toBe(true);
    el('syncBar').querySelector<HTMLButtonElement>('button[data-i="1"]')?.click();
    await sleep(100);
    expect(hooks.drive!.uploads.filter((u) => u.workId === B.id)).toEqual([]);
  });

  it('shown while another work was being opened, its buttons do nothing to the work open now', async () => {
    const { syncCheck, hideBar } = await import('../src/ui/drive');
    const B = storyWork('B2');
    let open: Work = (await store.works.get(A.id))!;
    const fake = { work: () => open, save: () => undefined, flush: async () => undefined, online: () => true, openWork: async () => undefined } as unknown as App;
    try {
      await syncCheck(fake, { clientId: () => 'x', defaults: () => DEFAULTS, reopenLibrary: () => undefined });
      expect(el('syncBar').hidden).toBe(false);
      open = B; // the writer opened B before the bar came up
      el('syncBar').querySelector<HTMLButtonElement>('button[data-i="1"]')!.click();
      await sleep(100);
      expect(hooks.drive!.uploads).toEqual([]);
    } finally { hideBar(); }
  });
});

/* ================= Canva 마감 Return in another window ================= */
describe('Canva 마감본 brought back in another window', () => {
  it('tells the other windows, and a window told takes the new pages so its next save keeps them', async () => {
    const C = storyWork('C');
    C.finished = { designId: 'D_C', editUrl: 'https://www.canva.com/design/D_C/edit', images: [], at: 1, on: false };
    await openFromLibrary(C);
    const other = new BroadcastChannel('cardnovel');
    const heard: { type?: string; workId?: string; finished?: Work['finished'] }[] = [];
    other.onmessage = (e) => heard.push(e.data);
    try {
      // this window pulls the pages (as the window Canva returned to does)
      el('finishBox').querySelector<HTMLButtonElement>('[data-fa="pull"]')!.click();
      await until(() => heard.some((m) => m.type === 'canva-finished'));
      const m = heard.find((x) => x.type === 'canva-finished')!;
      expect(m.workId).toBe(C.id);
      expect(m.finished?.images).toEqual(pages('F'));

      // another window brought back newer pages for the work open here
      other.postMessage({ type: 'canva-finished', workId: C.id, finished: { designId: 'D_C2', editUrl: C.finished.editUrl, images: pages('R2_'), at: 2, on: true } });
      await until(() => cur().finished?.designId === 'D_C2');
      expect(cur().finished?.images).toEqual(pages('R2_'));
      // a later edit here does not put the old pages back
      type(3, '여기서 고친 글');
      let stored: Work | null = null;
      const t0 = Date.now();
      while (stored?.cards[3].text !== '여기서 고친 글' && Date.now() - t0 < 8000) { await sleep(50); stored = await store.works.get(C.id); }
      expect(stored?.cards[3].text).toBe('여기서 고친 글');
      expect(stored?.finished?.images).toEqual(pages('R2_'));
      // a message for a work not open here changes nothing
      other.postMessage({ type: 'canva-finished', workId: 'someOtherWork', finished: { designId: 'X', images: pages('X'), at: 3, on: true } });
      await sleep(100);
      expect(cur().finished?.designId).toBe('D_C2');
    } finally { other.close(); }
  });
});

/* ================= Drive: what is recorded as synced ================= */
describe('Drive backup during an edit', () => {
  it('records as agreed the save time it uploaded, not one from an edit made while the upload ran', async () => {
    const saved = hooks.drive;
    hooks.drive = null; // the real Drive client, with Google's answers below
    const { connect, disconnect, syncedMap } = await import('../src/drive');
    const { backupOne } = await import('../src/ui/drive');
    (window as unknown as { google: unknown }).google = {
      accounts: { oauth2: {
        initTokenClient: (c: { callback: (r: { access_token: string; expires_in: number }) => void }) => ({ requestAccessToken: () => c.callback({ access_token: 'TOKEN', expires_in: 3600 }) }),
        revoke: () => undefined,
      } },
    };
    const w = newWork(DEFAULTS);
    w.updatedAt = 1000;
    let onDrive = '';
    const prev = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const u = decodeURIComponent(url.replace(/\+/g, ' '));
      const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
      if (u.includes("key='cardnovelId'")) return json({ files: onDrive ? [{ id: 'F1', name: 'x', modifiedTime: '', appProperties: { app: 'cardnovel', cardnovelId: w.id, updatedAt: onDrive } }] : [] });
      if (u.includes('google-apps.folder')) return json({ files: [{ id: 'FOLDER' }] });
      if (u.includes('/upload/drive/v3/files')) {
        onDrive = JSON.parse(String(init.body)).appProperties.updatedAt;
        return new Response(null, { headers: { location: 'https://upload.example/s' } });
      }
      if (url === 'https://upload.example/s') {
        w.updatedAt = 2000; // the writer typed while the body was going up
        return json({ id: 'F1', name: 'x', modifiedTime: '' });
      }
      return new Response('nope', { status: 500 });
    });
    try {
      await connect('client.apps.googleusercontent.com');
      expect(await backupOne(w)).toBe('saved');
      expect(onDrive).toBe('1000');
      expect((await syncedMap())[w.id]).toBe(1000);
      // the next backup sees only this device's edit, not a change made on another device
      w.updatedAt = 3000;
      expect(await backupOne(w)).toBe('saved');
    } finally {
      vi.stubGlobal('fetch', prev);
      disconnect();
      hooks.drive = saved;
    }
  });
});

/* ================= narration ================= */
describe('reels narration', () => {
  it('stops asking for the other cards once one card’s voice failed, and reports no progress after that', async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.AudioBuffer = class {
      length: number; numberOfChannels: number; sampleRate: number; private ch: Float32Array[];
      constructor(o: { length: number; numberOfChannels: number; sampleRate: number }) {
        this.length = o.length; this.numberOfChannels = o.numberOfChannels; this.sampleRate = o.sampleRate;
        this.ch = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
      }
      getChannelData(c: number) { return this.ch[c]; }
      copyToChannel(src: Float32Array, c: number) { this.ch[c].set(src); }
    };
    const { narrate } = await import('../src/narration');
    let calls = 0;
    hooks.speech = async (_req) => {
      const n = ++calls;
      await sleep(10);
      if (n === 1) throw new AiError('upstream');
      return { kind: 'pcm', data: new ArrayBuffer(2), rate: 24000 };
    };
    let failed = false, after = 0;
    try {
      const w = storyWork('N' + Math.random().toString(36).slice(2, 6));
      const run = narrate(w, { provider: 'google', key: 'k', model: 'tts', voice: 'Kore', style: 'calm', speed: 1 }, false, () => { if (failed) after++; }, new AbortController().signal);
      await expect(run.catch((e) => { failed = true; throw e; })).rejects.toBeInstanceOf(AiError);
      await sleep(300);
      expect(calls).toBeLessThanOrEqual(3);
      expect(after).toBe(0);
    } finally { hooks.speech = null; delete g.AudioBuffer; }
  });
});

/* ================= Canva picture links ================= */
describe('Canva download links the server fetches', () => {
  it('come from Canva’s hosts and the storage it serves from (a Canva AI result’s host is not documented)', async () => {
    const { checkExportUrl } = await import('../api/_lib/finish');
    const { outcome } = await import('../api/_canva/ai-image');
    for (const ok of ['https://export-download.canva.com/abc/1.jpg?sig=x', 'https://document-export.canva.com/p1.jpg', 'https://media.canva-user-content.com/gen/1.png', 'https://bucket.s3.amazonaws.com/gen/1.png', 'https://d123.cloudfront.net/gen/1.png']) {
      expect(checkExportUrl(ok)).toBe(ok);
    }
    for (const bad of ['http://export-download.canva.com/1.jpg', 'https://evilcanva.com/x.png', 'https://canva.com.evil.com/x.png', 'https://evil.example.com/x.png', 'https://169.254.169.254/latest/meta-data']) {
      expect(() => checkExportUrl(bad), bad).toThrow();
    }
    expect(outcome({ id: 'J', status: 'success', result: { image: { url: 'https://evil.example.com/x.png' } } })).toMatchObject({ status: 'failure', code: 'ai_no_image' });
  });
});

/* ================= desktop updater ================= */
describe('desktop update put in place when the app quits', () => {
  it('still quits when the update cannot be written', async () => {
    const require = createRequire(import.meta.url);
    const Module = require('node:module') as { _load: (request: string, ...rest: unknown[]) => unknown };
    const dir = mkdtempSync(join(tmpdir(), 'cardnovel-test-'));
    writeFileSync(join(dir, 'updater.json'), JSON.stringify({ auto: true }));
    const bytes = new TextEncoder().encode('the next AppImage');
    const name = 'CardNovel-9.9.9-linux-x86_64.AppImage';
    const fileUrl = `https://github.com/doguri25/cardnovel/releases/download/desktop-v9.9.9/${name}`;
    const manifest = { version: '9.9.9', files: [{ name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), url: fileUrl }] };
    const on: Record<string, (e: { preventDefault(): void }) => void> = {};
    let quits = 0;
    const electron = {
      app: { getPath: () => dir, getVersion: () => '0.1.0', quit: () => { quits++; }, on: (ev: string, fn: (e: { preventDefault(): void }) => void) => { on[ev] = fn; }, relaunch: () => undefined, exit: () => undefined },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      net: { fetch: async (url: string) => (url === fileUrl ? new Response(bytes) : new Response(JSON.stringify(manifest))) },
      Notification: { isSupported: () => false },
      shell: { openPath: async () => '' },
      BrowserWindow: { getAllWindows: () => [] },
    };
    const load = Module._load;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const env = { APPIMAGE: process.env.APPIMAGE, FEED: process.env.CARDNOVEL_UPDATE_FEED };
    // an AppImage in a folder this user cannot write to (here: one that is not there)
    process.env.APPIMAGE = join(dir, 'not-writable', 'CardNovel.AppImage');
    delete process.env.CARDNOVEL_UPDATE_FEED;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    Module._load = function (this: unknown, request: string, ...rest: unknown[]) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
    try {
      const updater = require('../desktop/updater.js') as { check(manual?: boolean): Promise<void>; startAutoUpdate(): void };
      vi.useFakeTimers();
      try { updater.startAutoUpdate(); } finally { vi.useRealTimers(); }
      await updater.check(false); // downloads it, to put in place at quit
      let prevented = false;
      on['before-quit']({ preventDefault: () => { prevented = true; } });
      expect(prevented).toBe(true);
      await sleep(100);
      expect(quits).toBe(1);
    } finally {
      Module._load = load;
      Object.defineProperty(process, 'platform', platform);
      if (env.APPIMAGE === undefined) delete process.env.APPIMAGE; else process.env.APPIMAGE = env.APPIMAGE;
      if (env.FEED !== undefined) process.env.CARDNOVEL_UPDATE_FEED = env.FEED;
    }
  });
});
