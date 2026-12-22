// Picture flows that finish after the writer moved on: 모든 그림 그리기, one card's picture, 후보, 인물 기준 그림, Canva, thumbnails.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced (the harness of fix-app.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError } from '../src/ai/providers';
import { DEFAULTS, directionSig, newWork, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
  drawCard: null as null | ((w: { id: string; cards: { id: string; text: string; scene: string }[] }, i: number, variant?: string, refs?: { chars?: unknown; cover?: unknown } | null) => Promise<{ img?: string; svg?: string }>),
  drawCharacterSheet: null as null | (() => Promise<string>),
  shrinkImage: null as null | ((url: string) => Promise<string>),
  confirm: null as null | (() => Promise<boolean>),
  exportDesign: null as null | ((designId: string) => Promise<string>),
  createDesign: null as null | (() => Promise<{ designId: string; editUrl: string }>),
  renderCard: null as null | ((ctx: unknown, w: unknown, i: number) => Promise<void>),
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
  return {
    ...m,
    drawCard: (...a: Parameters<typeof m.drawCard>) => (hooks.drawCard ? hooks.drawCard(a[0], a[1], a[5], a[3]) : m.drawCard(...a)),
    drawCharacterSheet: (...a: Parameters<typeof m.drawCharacterSheet>) => (hooks.drawCharacterSheet ? hooks.drawCharacterSheet() : m.drawCharacterSheet(...a)),
    shrinkImage: (...a: Parameters<typeof m.shrinkImage>) => (hooks.shrinkImage ? hooks.shrinkImage(a[0]) : m.shrinkImage(...a)),
  };
});
vi.mock('../src/ui/dom', async (orig) => {
  const m = await orig<typeof import('../src/ui/dom')>();
  return { ...m, confirmBox: async () => (hooks.confirm ? hooks.confirm() : true) };
});
vi.mock('../src/canva', async (orig) => {
  const m = await orig<typeof import('../src/canva')>();
  return {
    ...m,
    exportDesign: (id: string) => (hooks.exportDesign ? hooks.exportDesign(id) : m.exportDesign(id)),
    createDesign: (...a: Parameters<typeof m.createDesign>) => (hooks.createDesign ? hooks.createDesign() : m.createDesign(...a)),
  };
});
vi.mock('../src/render', async (orig) => {
  const m = await orig<typeof import('../src/render')>();
  return { ...m, renderCard: (...a: Parameters<typeof m.renderCard>) => (hooks.renderCard ? hooks.renderCard(a[0], a[1], a[2]) : m.renderCard(...a)) };
});

// longer than until()'s own limit, so a test that waits in vain ends (and puts its AI stand-ins back) before the next one starts
vi.setConfig({ testTimeout: 30000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(15); }
}
/** An AI answer held back until the test lets it through. */
function gate() { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; }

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
const drawing = () => !el('btnArtStop').hidden;
const closeModal = async () => { if (!el('modal').hidden) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await until(() => el('modal').hidden); } };
/** Waits for the stored copy of work `id` to pass `ok`. */
async function storedUntil(id: string, ok: (w: Work) => boolean, ms = 5000): Promise<Work> {
  const t0 = Date.now();
  let w = (await store.works.get(id))!;
  while (!ok(w) && Date.now() - t0 < ms) { await sleep(30); w = (await store.works.get(id))!; }
  return w;
}
const png = (name = 'x.png') => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png', lastModified: 1 });
const pasteImage = (target: EventTarget = document.body) => {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { files: [png()], items: [], types: ['Files'], getData: () => '' } });
  target.dispatchEvent(e);
  return e;
};
const selectCard = (i: number) => row(i).querySelector<HTMLElement>('.num span')!.click();
const setImageProvider = (p: string) => {
  const sel = el<HTMLSelectElement>('imageProvider');
  sel.value = p;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
};

beforeAll(async () => {
  installDom();
  const { saveSettings, DEFAULT_SETTINGS } = await import('../src/settings');
  await saveSettings({
    ...DEFAULT_SETTINGS,
    keys: { ...DEFAULT_SETTINGS.keys, anthropic: 'sk-ant-test', google: 'g-test' },
    models: { ...DEFAULT_SETTINGS.models, anthropic: 'claude-test', geminiImage: 'gemini-test' },
    imageAI: { provider: 'claude', model: 'claude-test' },
  });
  store = await import('../src/store');
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
}, 30000);

/* ================= 13 ================= */
describe('모든 그림 그리기 when the picture AI is changed while it runs', () => {
  it('goes on with the AI the writer said yes to, and does not open the settings for each card', async () => {
    const w = storyWork('AI');
    w.imageAI = { provider: 'gemini', model: 'gemini-test' };
    await openFromLibrary(w);
    const calls: { i: number; cover: boolean }[] = [];
    const g = gate();
    hooks.drawCard = async (_wk, i, _v, refs) => {
      calls.push({ i, cover: !!refs?.cover });
      if (calls.length > 1) await g.wait; // the cover comes back at once
      return { img: 'data:image/png;base64,AAAA' };
    };
    try {
      el<HTMLButtonElement>('btnArtAll').click();
      await until(() => calls.length === 3);
      setImageProvider('upload');
      g.open();
      await until(() => !drawing(), 15000);
      expect(el('modal').hidden).toBe(true); // 설정 was not opened
      expect(calls).toHaveLength(19);
      // drawn with the AI it started with, the cover still sent along with each card
      expect(calls.filter((c) => c.i !== 0).every((c) => c.cover)).toBe(true);
      expect(cur().cards.filter((c) => c.img && c.imgSource === 'gemini')).toHaveLength(19);
      expect(el('artStatus').textContent).toContain('19장');
    } finally {
      hooks.drawCard = null;
      await closeModal();
      setImageProvider('claude');
    }
  });
});

describe('모든 그림 그리기 ending after the picture AI was switched to one that cannot draw', () => {
  it('leaves the button off for 올리기', async () => {
    await openFromLibrary(storyWork('OFF'));
    const g = gate();
    hooks.drawCard = async () => { await g.wait; return { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' }; };
    try {
      el<HTMLButtonElement>('btnArtAll').click();
      await until(() => drawing());
      setImageProvider('upload');
      g.open();
      await until(() => !drawing(), 15000);
      expect(el<HTMLButtonElement>('btnArtAll').disabled).toBe(true);
    } finally { hooks.drawCard = null; setImageProvider('claude'); }
  });
});

describe('a scene rewritten for a copy of the work opened meanwhile', () => {
  it('is the AI\'s now, not marked as the writer\'s', async () => {
    const w = storyWork('SB');
    w.cards[5].scene = 'Writer scene from before.';
    w.cards[5].sceneFor = '완전히 다른 예전 글이었다. 그때는 바다가 배경이었고 아무도 없었다.';
    w.cards[5].sceneByWriter = true; // typed, but the words changed a lot since: stale
    const A = await openFromLibrary(w);
    const g = gate();
    let asked = false;
    hooks.generateJSON = async (req) => { if (req.tag !== 'scene') throw new AiError('empty'); asked = true; await g.wait; return { scenes: [{ card: 6, scene: 'AI scene for 6' }] }; };
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    try {
      row(5).querySelector<HTMLButtonElement>('[data-act="ai"]')!.click();
      await until(() => asked);
      await openFromLibrary(storyWork('SB-other'));
      await sleep(1200);
      await openFromLibrary((await store.works.get(A.id))!); // the same work again: a new copy
      g.open();
      await until(() => cur().cards[5].scene === 'AI scene for 6');
      expect(cur().cards[5].sceneByWriter).toBeFalsy();
    } finally { hooks.generateJSON = null; hooks.drawCard = null; }
  });
});

/* ================= 10 ================= */
describe('그리기 on one card while the writer puts a picture on it', () => {
  it('keeps the picture the writer put there, and says so', async () => {
    await openFromLibrary(storyWork('P'));
    document.querySelector<HTMLButtonElement>('#stepNav [data-tab="cards"]')!.click();
    const g = gate();
    let n = 0;
    hooks.drawCard = async () => { n++; await g.wait; return { svg: '<svg xmlns="http://www.w3.org/2000/svg" data-ai="1"/>' }; };
    try {
      row(5).querySelector<HTMLButtonElement>('[data-act="ai"]')!.click();
      await until(() => n === 1);
      selectCard(5);
      (document.activeElement as HTMLElement | null)?.blur();
      pasteImage();
      await until(() => !!cur().cards[5].img);
      const pasted = cur().cards[5].img;
      g.open();
      await until(() => !row(5).querySelector('.pic.busy'));
      expect(cur().cards[5].img).toBe(pasted);
      expect(cur().cards[5].imgSource).toBe('upload');
      expect(cur().cards[5].svg).toBeUndefined();
      expect(el('artStatus').textContent).toContain('그대로');
    } finally { hooks.drawCard = null; }
  });

  it('「다시」 still replaces the picture the card had', async () => {
    const w = storyWork('R');
    w.cards[5].svg = '<svg xmlns="http://www.w3.org/2000/svg" data-old="1"/>';
    w.cards[5].imgSource = 'claude';
    await openFromLibrary(w);
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg" data-new="1"/>' });
    try {
      row(5).querySelector<HTMLButtonElement>('[data-act="ai"]')!.click();
      await until(() => !!cur().cards[5].svg?.includes('data-new') && !row(5).querySelector('.pic.busy'));
      expect(el('artStatus').textContent).toContain('6번 카드 그림을 넣었어요');
    } finally { hooks.drawCard = null; }
  });
});

/* ================= 14 ================= */
describe('후보 on a card whose words changed', () => {
  const pickable = () => document.querySelectorAll('#modal [data-pick]:not([disabled])').length;
  it('asks about the cost before the scene is written, and leaves no busy line behind', async () => {
    const w = storyWork('CS');
    w.cards[6].scene = '';
    await openFromLibrary(w);
    let sceneReqs = 0;
    const atConfirm: number[] = [];
    let answer = false;
    hooks.generateJSON = async (req) => {
      if (req.tag !== 'scene') throw new AiError('upstream');
      sceneReqs++;
      return { scenes: [{ card: 7, scene: 'A new scene for card seven.' }] };
    };
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg" data-cand="1"/>' });
    hooks.confirm = async () => { atConfirm.push(sceneReqs); return answer; };
    try {
      // 취소 costs nothing
      row(6).querySelector<HTMLButtonElement>('[data-act="cands"]')!.click();
      await until(() => atConfirm.length === 1);
      await sleep(100);
      expect(sceneReqs).toBe(0);
      answer = true;
      row(6).querySelector<HTMLButtonElement>('[data-act="cands"]')!.click();
      await until(() => pickable() === 2);
      expect(atConfirm).toEqual([0, 0]);
      expect(sceneReqs).toBe(1);
      expect(cur().cards[6].scene).toBe('A new scene for card seven.');
      document.querySelector<HTMLButtonElement>('#modal [data-pick="0"]')!.click();
      await until(() => el('modal').hidden);
      expect(cur().cards[6].svg).toContain('data-cand');
      expect(el('artStatus').className).not.toContain('busy');
      expect(el('artStatus').textContent).not.toContain('다시 쓰는 중');
    } finally { hooks.generateJSON = null; hooks.drawCard = null; hooks.confirm = null; await closeModal(); }
  });
});

/* ================= 11 ================= */
describe('인물 기준 그림 while another work is opened', () => {
  it('「AI로 만들기」 puts the picture into the work it was made for, and the work opened does not claim it', async () => {
    const w = storyWork('RA');
    w.imageAI = { provider: 'gemini', model: 'gemini-test' };
    const A = await openFromLibrary(w);
    const g = gate();
    let n = 0;
    hooks.drawCharacterSheet = async () => { n++; await g.wait; return 'data:image/jpeg;base64,REF'; };
    try {
      el<HTMLButtonElement>('btnRefAI').click();
      await until(() => n === 1);
      const B = await openFromLibrary(storyWork('RB'));
      g.open();
      const stored = await storedUntil(A.id, (x) => !!x.style.refImage);
      expect(stored.style.refImage).toBe('data:image/jpeg;base64,REF');
      await until(() => !el<HTMLButtonElement>('btnRefAI').disabled);
      expect(cur().id).toBe(B.id);
      expect(cur().style.refImage).toBeUndefined();
      expect(el('artStatus').textContent).not.toContain('인물 기준 그림을 넣었어요');
      await sleep(1200); // the autosave
      expect((await store.works.get(B.id))!.style.refImage).toBeUndefined();
    } finally { hooks.drawCharacterSheet = null; }
  });

  it('an uploaded one goes into the work it was chosen for', async () => {
    const A = await openFromLibrary(storyWork('UA'));
    const g = gate();
    let n = 0;
    hooks.shrinkImage = async () => { n++; await g.wait; return 'data:image/jpeg;base64,UPREF'; };
    try {
      el('btnRefUpload').click();
      const fi = el<HTMLInputElement>('fileInput');
      Object.defineProperty(fi, 'files', { value: [png()], configurable: true });
      fi.dispatchEvent(new Event('change'));
      await until(() => n === 1);
      const B = await openFromLibrary(storyWork('UB'));
      g.open();
      const stored = await storedUntil(A.id, (x) => !!x.style.refImage);
      expect(stored.style.refImage).toBe('data:image/jpeg;base64,UPREF');
      expect(cur().id).toBe(B.id);
      expect(cur().style.refImage).toBeUndefined();
    } finally { hooks.shrinkImage = null; }
  });
});

/* ================= 15 ================= */
describe('Canva on a card that is moved, or in a work left meanwhile', () => {
  const canvaWork = (name: string) => {
    const w = storyWork(name);
    w.imageAI = { provider: 'canva', model: '' };
    w.cards[5].canvaDesignId = 'DES5';
    return w;
  };

  it('「Canva에서 가져오기」 puts the picture on the moved card and frees its row', async () => {
    await openFromLibrary(canvaWork('CV'));
    const g = gate();
    let n = 0;
    hooks.exportDesign = async () => { n++; await g.wait; return 'data:image/png;base64,CANVA'; };
    try {
      row(5).querySelector<HTMLButtonElement>('[data-act="canvaImport"]')!.click();
      await until(() => n === 1);
      row(5).querySelector<HTMLButtonElement>('[data-act="up"]')!.click(); // ▲ while it is exported
      expect(cur().cards[4].canvaDesignId).toBe('DES5');
      g.open();
      await until(() => !!cur().cards[4].img);
      await sleep(50);
      expect(row(4).querySelector('.pic.busy')).toBeNull();
      expect(row(4).querySelector<HTMLButtonElement>('[data-act="canva"]')!.disabled).toBe(false);
      expect(row(4).querySelector('.pic img')).not.toBeNull();
      expect(el('artStatus').textContent).toContain('5번 카드에 Canva 그림을 넣었어요');
    } finally { hooks.exportDesign = null; }
  });

  it('「Canva에서 가져오기」 finishing after another work was opened goes into its own work', async () => {
    const A = await openFromLibrary(canvaWork('CA'));
    const g = gate();
    let n = 0;
    hooks.exportDesign = async () => { n++; await g.wait; return 'data:image/png;base64,CANVA'; };
    try {
      row(5).querySelector<HTMLButtonElement>('[data-act="canvaImport"]')!.click();
      await until(() => n === 1);
      const B = await openFromLibrary(storyWork('CB'));
      g.open();
      const stored = await storedUntil(A.id, (x) => !!x.cards[5].img);
      expect(stored.cards[5].img).toBeTruthy();
      expect(stored.cards[5].imgSource).toBe('canva');
      expect(cur().id).toBe(B.id);
      expect(cur().cards.some((c) => c.img)).toBe(false);
      expect(el('artStatus').textContent).not.toContain('Canva 그림을 넣었어요');
    } finally { hooks.exportDesign = null; }
  });

  it('「Canva에서 그리기」 keeps the design on the moved card, and on its own work after another is opened', async () => {
    await openFromLibrary(canvaWork('CD'));
    let g = gate();
    let n = 0;
    hooks.createDesign = async () => { n++; await g.wait; return { designId: `NEW${n}`, editUrl: 'https://www.canva.com/design/x/edit' }; };
    try {
      row(6).querySelector<HTMLButtonElement>('[data-act="canva"]')!.click();
      await until(() => n === 1);
      row(6).querySelector<HTMLButtonElement>('[data-act="up"]')!.click();
      g.open();
      await until(() => cur().cards[5].canvaDesignId === 'NEW1');
      await sleep(50);
      expect(row(5).querySelector('.pic.busy')).toBeNull();
      expect(row(5).querySelector<HTMLButtonElement>('[data-act="canva"]')!.disabled).toBe(false);

      const A = cur();
      g = gate();
      row(7).querySelector<HTMLButtonElement>('[data-act="canva"]')!.click();
      await until(() => n === 2);
      await openFromLibrary(storyWork('CE'));
      g.open();
      const stored = await storedUntil(A.id, (x) => x.cards[7].canvaDesignId === 'NEW2');
      expect(stored.cards[7].canvaDesignId).toBe('NEW2');
    } finally { hooks.createDesign = null; }
  });
});

/* ================= 28 ================= */
describe('the thumbnail strip while the writer turns cards', () => {
  it('each thumbnail shows its own card when another card is picked while they are redrawn', async () => {
    await openFromLibrary(storyWork('TH'));
    // a context of its own for each canvas, that knows which card it shows
    type Ctx = Record<string | symbol, unknown> & { shows: number };
    const ctxs = new WeakMap<object, Ctx>();
    const noop = () => undefined;
    const ctxOf = (canvas: HTMLCanvasElement): Ctx => {
      let c = ctxs.get(canvas);
      if (!c) {
        const t = { shows: -1 } as Ctx;
        c = new Proxy(t, {
          get(o, k) {
            if (k in o) return o[k];
            if (k === 'drawImage') return (src: unknown) => { const from = ctxs.get(src as object); if (from) o.shows = from.shows; };
            if (k === 'measureText') return () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern') return () => ({ addColorStop: noop });
            if (k === 'getImageData' || k === 'createImageData') return (w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(4 * w * h) });
            if (k === 'canvas') return canvas;
            return noop;
          },
          set(o, k, v) { o[k] = v; return true; },
        });
        ctxs.set(canvas, c);
      }
      return c;
    };
    const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    const shared = proto.getContext;
    proto.getContext = function (this: HTMLCanvasElement) { return ctxOf(this); };
    let last = Date.now(), armed = false;
    const settle = async () => { last = Date.now(); await until(() => Date.now() - last > 400, 15000); };
    hooks.renderCard = async (ctx, _w, i) => {
      last = Date.now();
      if (armed && i === 4) { armed = false; (el('thumbs').children[6] as HTMLElement).click(); } // → card 07 while 05 is drawn
      await sleep(15);
      (ctx as Ctx).shows = i;
      last = Date.now();
    };
    try {
      await settle();
      (el('thumbs').children[5] as HTMLElement).click();
      await settle();
      armed = true;
      const theme = [...document.querySelectorAll<HTMLButtonElement>('#themes button[data-k]')].find((b) => b.dataset.k !== cur().theme)!;
      theme.click(); // every thumbnail is redrawn
      await settle();
      expect(armed).toBe(false);
      const thumb = (i: number) => el('thumbs').children[i].querySelector('canvas')!;
      expect(Array.from({ length: 20 }, (_, i) => ctxs.get(thumb(i))?.shows)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    } finally {
      hooks.renderCard = null;
      proto.getContext = shared;
    }
  });
});

declare global { interface Window { __cardnovel?: { work: () => Work } } }
