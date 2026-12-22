// The Gemini 앱 helper while the writer keeps working: a picture still being made smaller when the writer moves on.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULTS, directionSig, newWork, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
  drawCard: null as null | ((w: { id: string; cards: { id: string; text: string; scene: string }[] }, i: number, variant?: string) => Promise<{ img?: string; svg?: string }>),
  confirm: null as null | (() => Promise<boolean>),
  /** how long a picture takes to load (and so to be made smaller), as on a phone */
  imageDelay: 0,
}));

vi.mock('../src/ai/providers', async (orig) => {
  const m = await orig<typeof import('../src/ai/providers')>();
  return {
    ...m,
    generateJSON: (req: Parameters<typeof m.generateJSON>[0]) => (hooks.generateJSON ? hooks.generateJSON(req) : m.generateJSON(req)),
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
    set src(v: string) { this.s = v; setTimeout(() => this.onload?.(), hooks.imageDelay); }
    get src() { return this.s; }
    decode() { return Promise.resolve(); }
    addEventListener() { /* not used */ }
  }
  vi.stubGlobal('Image', FakeImage);
}

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const cur = (): Work => window.__cardnovel!.work();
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

beforeAll(async () => {
  installDom();
  const { saveSettings, DEFAULT_SETTINGS } = await import('../src/settings');
  await saveSettings({
    ...DEFAULT_SETTINGS,
    keys: { ...DEFAULT_SETTINGS.keys, anthropic: 'sk-ant-test' },
    models: { ...DEFAULT_SETTINGS.models, anthropic: 'claude-test' },
    imageAI: { provider: 'claude', model: 'claude-test' },
  });
  store = await import('../src/store');
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
}, 30000);

describe('the Gemini 앱 helper while a picture is still being made smaller', () => {
  const png = (name = 'x.png', lastModified = 1) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png', lastModified });
  const pasteImage = (target: EventTarget = document.body) => {
    const e = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'clipboardData', { value: { files: [png()], items: [], types: ['Files'], getData: () => '' } });
    target.dispatchEvent(e);
    return e;
  };
  const closeModal = async () => { document.querySelector<HTMLButtonElement>('#modal [data-a="close"]')?.click(); await until(() => el('modal').hidden); };

  it('「카드에 넣기」 stops when the writer closes the helper and opens another work: that work keeps its own pictures', async () => {
    const B = storyWork('B');
    B.cards.forEach((c, i) => { c.svg = `<svg xmlns="http://www.w3.org/2000/svg" data-b="${i}"/>`; c.imgSource = 'claude'; });
    await store.works.put(B);
    const A = await openFromLibrary(storyWork('A'));
    el('btnGeminiApp').click();
    await until(() => !!document.querySelector('#modal #gxFiles'));
    hooks.imageDelay = 120;
    try {
      const input = document.querySelector<HTMLInputElement>('#modal #gxFiles')!;
      Object.defineProperty(input, 'files', { value: Array.from({ length: 12 }, (_, k) => png(`g${k}.png`, k + 1)), configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => document.querySelectorAll('#modal .gx-review select').length === 12);
      document.querySelector<HTMLButtonElement>('#modal [data-a="apply"]')!.click();
      await sleep(150);
      expect(cur().id).toBe(A.id);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => el('modal').hidden);
      await openFromLibrary(B);
      // long enough for every one of the 12 pictures to have been made smaller
      await sleep(2500);
      expect(cur().id).toBe(B.id);
      expect(cur().cards.filter((c) => c.imgSource === 'gemini-app').map((c) => c.id)).toEqual([]);
      expect(cur().cards.every((c, i) => !c.img && c.svg === `<svg xmlns="http://www.w3.org/2000/svg" data-b="${i}"/>`)).toBe(true);
      const stored = (await store.works.get(B.id))!;
      expect(stored.cards.every((c) => !c.img && !!c.svg)).toBe(true);
      // the writer is told it stopped, and how many went on the work they were for
      await until(() => (el('toast').textContent ?? '').includes('멈췄어요'));
    } finally { hooks.imageDelay = 0; }
  });

  it('a paste that finishes after the writer picked another card leaves ▶ on the card the writer picked', async () => {
    const w = storyWork('R');
    w.style.refImage = 'data:image/jpeg;base64,AAAA';
    await openFromLibrary(w);
    el('btnGeminiApp').click();
    await until(() => !el('modal').hidden && !!document.querySelector('#modal .gx-row'));
    hooks.imageDelay = 300;
    try {
      // with a reference picture, ▶ starts on 01
      expect(document.querySelector('#modal .gx-row.target')?.getAttribute('data-i')).toBe('0');
      pasteImage();
      await sleep(80);
      // while the first picture is being made smaller, the writer copies card 10's prompt to do that one next
      document.querySelector<HTMLButtonElement>('#modal [data-copy="9"]')!.click();
      await until(() => document.querySelector('#modal .gx-row.target')?.getAttribute('data-i') === '9');
      await until(() => !!cur().cards[0].img);
      await sleep(30);
      expect(cur().cards[0].imgSource).toBe('gemini-app');
      expect(document.querySelector('#modal .gx-row.target')?.getAttribute('data-i')).toBe('9');
      // so card 10's picture goes onto card 10
      pasteImage();
      await until(() => !!cur().cards[9].img);
      expect(cur().cards[1].img).toBeUndefined();
    } finally { hooks.imageDelay = 0; await closeModal(); }
  });
});

declare global { interface Window { __cardnovel?: { work: () => Work } } }
