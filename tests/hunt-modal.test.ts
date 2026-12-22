// Dialogs that close: what they leave behind on the shared window, work that finishes after they closed,
// and the 설정집's question about unsaved entries.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced
// (the harness is the one in fix-app.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError } from '../src/ai/providers';
import { CARD_VARIANTS } from '../src/ai/compose';
import { DEFAULTS, directionSig, newWork, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
  drawCard: null as null | ((w: { id: string; cards: { id: string; text: string; scene: string }[] }, i: number, variant?: string, signal?: AbortSignal) => Promise<{ img?: string; svg?: string }>),
  confirm: null as null | (() => Promise<boolean>),
  /** the real question window instead of the stand-in */
  realConfirm: false,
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
  return { ...m, drawCard: (...a: Parameters<typeof m.drawCard>) => (hooks.drawCard ? hooks.drawCard(a[0], a[1], a[5], a[4]) : m.drawCard(...a)) };
});
vi.mock('../src/ui/dom', async (orig) => {
  const m = await orig<typeof import('../src/ui/dom')>();
  return { ...m, confirmBox: (...a: Parameters<typeof m.confirmBox>) => (hooks.realConfirm ? m.confirmBox(...a) : hooks.confirm ? hooks.confirm() : Promise.resolve(true)) };
});

// longer than until()'s own limit, so a test that waits in vain ends (and puts its AI stand-ins back) before the next one starts
vi.setConfig({ testTimeout: 30000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean | Promise<boolean>, ms = 8000) {
  const t0 = Date.now();
  while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(15); }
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
let bible: typeof import('../src/bible');

/** Opens `w` from the library, the way the writer does. */
async function openFromLibrary(w: Work): Promise<Work> {
  await store.works.put(w);
  el('btnLibrary').click();
  const sel = `.work[data-id="${w.id}"] [data-a="open"]`;
  await until(() => !!document.querySelector(sel));
  document.querySelector<HTMLButtonElement>(sel)!.click();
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
  bible = await import('../src/bible');
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
}, 30000);

/* ================= helpers for dialogs ================= */
const heading = () => document.querySelector('#modal h2')?.textContent ?? '';
const pickable = () => document.querySelectorAll('#modal [data-pick]:not([disabled])').length;
const key = (k: string, mods: KeyboardEventInit = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
const esc = () => key('Escape');
const backdrop = () => {
  el('modal').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  el('modal').dispatchEvent(new MouseEvent('click', { bubbles: true }));
};
/** Closes whatever dialog is open (a question is answered 「취소」/「버리기」). */
async function closeAll() {
  for (let n = 0; n < 5 && !el('modal').hidden; n++) { esc(); await sleep(30); }
  await until(() => el('modal').hidden, 2000);
}
/** Promise rejections nothing handled while the test ran (the app shows 「잠깐 문제가 생겼어요」 for these). */
function unhandled() {
  const seen: string[] = [];
  const on = (e: unknown) => { seen.push(String((e as Error)?.message ?? e)); };
  process.on('unhandledRejection', on);
  return { seen, stop: () => { process.off('unhandledRejection', on); } };
}
const openHelperAndClose = async () => {
  el('btnGeminiApp').click();
  await until(() => !!document.querySelector('#modal .gx-row'));
  esc();
  await until(() => el('modal').hidden);
};
const directAnswer = (n = 19) => ({ characters: 'Minho: a Korean man in his 40s, navy uniform.', scenes: Array.from({ length: n }, (_, i) => ({ card: i + 1, scene: `Directed ${i + 1}` })) });

/* ================= #9 #16 a closed dialog's handlers stay on the window ================= */
describe('a closed dialog leaves no handlers behind', () => {
  it('#9 「이걸로」 in a later candidates window does not put an earlier, rejected candidate back on its card', async () => {
    await openFromLibrary(storyWork('C9'));
    hooks.drawCard = async (_w, i, variant) => ({ svg: `<svg xmlns="http://www.w3.org/2000/svg" data-card="${i}" data-v="${CARD_VARIANTS.indexOf(variant!)}"/>` });
    try {
      row(4).querySelector<HTMLButtonElement>('[data-act="cands"]')!.click();
      await until(() => pickable() === 2);
      document.querySelector<HTMLButtonElement>('#modal [data-pick="0"]')!.click();
      await until(() => el('modal').hidden);
      expect(cur().cards[4].svg).toContain('data-v="0"');
      row(8).querySelector<HTMLButtonElement>('[data-act="cands"]')!.click();
      await until(() => pickable() === 2);
      document.querySelector<HTMLButtonElement>('#modal [data-pick="1"]')!.click();
      await until(() => el('modal').hidden);
      expect(cur().cards[8].svg).toContain('data-card="8" data-v="1"');
      expect(cur().cards[4].svg).toContain('data-card="4" data-v="0"'); // still the one the writer picked
    } finally { hooks.drawCard = null; await closeAll(); }
  });

  it('#16 after the Gemini helper was open, 「← 보관함으로」 in the trash goes back to the library', async () => {
    await openFromLibrary(storyWork('L16'));
    await openHelperAndClose();
    const errors = unhandled();
    try {
      el('btnLibrary').click();
      await until(() => !!document.querySelector('#modal [data-a="trash"]'));
      document.querySelector<HTMLButtonElement>('#modal [data-a="trash"]')!.click();
      await until(() => !!document.querySelector('#modal .trash-head'));
      document.querySelector<HTMLButtonElement>('#modal .trash-head [data-a="back"]')!.click();
      await sleep(200);
      expect(heading()).toBe('작품 보관함');
      expect(document.querySelector('#modal .trash-head')).toBeNull();
      expect(errors.seen).toEqual([]);
    } finally { errors.stop(); await closeAll(); }
  });

  it('#16 after the Gemini helper was open, closing an edited 설정집 still asks to save, and 「저장」 keeps the edits', async () => {
    const w = storyWork('B16');
    w.series = 'hunt16-' + w.id;
    await openFromLibrary(w);
    await openHelperAndClose();
    hooks.realConfirm = true;
    try {
      el('btnBible').click();
      await until(() => !!document.querySelector('#modal #bibleRules'));
      const rules = el<HTMLTextAreaElement>('bibleRules');
      rules.value = '막차는 밤 11시 40분에 종점에 닿는다';
      rules.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector<HTMLButtonElement>('#modal [data-a="close"]')!.click();
      await sleep(50);
      expect(el('modal').hidden).toBe(false);
      expect(el('modal').textContent).toContain('저장할까요');
      document.querySelector<HTMLButtonElement>('#modal [data-a="yes"]')!.click();
      await until(async () => (await bible.loadBible(w.series)).rules.includes('11시 40분'));
    } finally { hooks.realConfirm = false; await closeAll(); }
  });
});

/* ================= #12 #18 work that finishes after its dialog closed ================= */
describe('work that finishes after its dialog closed', () => {
  it('#12 picking one candidate while the other is still drawing raises no error', async () => {
    await openFromLibrary(storyWork('A12'));
    const errors = unhandled();
    hooks.drawCard = (_w, i, variant, signal) => CARD_VARIANTS.indexOf(variant!) === 0
      ? Promise.resolve({ svg: `<svg xmlns="http://www.w3.org/2000/svg" data-card="${i}" data-v="0"/>` })
      : new Promise((_r, rej) => signal!.addEventListener('abort', () => rej(new DOMException('The operation was aborted.', 'AbortError'))));
    try {
      row(4).querySelector<HTMLButtonElement>('[data-act="cands"]')!.click();
      await until(() => pickable() === 1);
      document.querySelector<HTMLButtonElement>('#modal [data-pick="0"]')!.click();
      await until(() => el('modal').hidden);
      await sleep(150);
      expect(cur().cards[4].svg).toContain('data-v="0"');
      expect(el('toast').textContent).toContain('05번 카드에 넣었어요');
      expect(errors.seen).toEqual([]);
    } finally { errors.stop(); hooks.drawCard = null; await closeAll(); }
  });

  /** 연출 정리 started from the helper, held back until `g` opens; the helper is then closed with Esc. */
  const directFromHelperThenClose = async (name: string) => {
    const w = storyWork(name);
    w.style.directedFor = 'old';
    await openFromLibrary(w);
    const g = gate();
    hooks.generateJSON = async (req) => { if (req.tag !== 'direct') throw new AiError('empty'); await g.wait; return directAnswer(); };
    el('btnGeminiApp').click();
    await until(() => !!document.querySelector('#modal [data-a="direct"]'));
    document.querySelector<HTMLButtonElement>('#modal [data-a="direct"]')!.click();
    await sleep(30);
    esc();
    await until(() => el('modal').hidden);
    return g;
  };

  it('#18 연출 정리 finishing after the helper closed leaves the dialog open now (설정) alone', async () => {
    try {
      const g = await directFromHelperThenClose('D18');
      el('btnSettings').click();
      await until(() => heading() === '설정');
      g.open();
      await until(() => cur().cards[5].scene === 'Directed 6');
      await sleep(150);
      expect(el('modal').hidden).toBe(false);
      expect(heading()).toBe('설정');
      expect(document.querySelector('#modal .gx-step')).toBeNull();
    } finally { hooks.generateJSON = null; await closeAll(); }
  });

  it('#18 연출 정리 finishing after the helper closed paints nothing into the closed window', async () => {
    try {
      const g = await directFromHelperThenClose('E18');
      g.open();
      await until(() => cur().cards[5].scene === 'Directed 6');
      await sleep(150);
      expect(el('modal').hidden).toBe(true);
      expect(document.querySelector('#modal .gx-step')).toBeNull();
      expect(document.getElementById('gxStatus')).toBeNull();
    } finally { hooks.generateJSON = null; await closeAll(); }
  });
});

describe('설정집 AI work that finishes after it closed', () => {
  it('「AI로 채우기」 still running when the 설정집 closes ends quietly, with no error', async () => {
    const w = storyWork('BQ');
    w.series = 'BQ 시리즈';
    await openFromLibrary(w);
    const g = gate();
    let asked = false;
    hooks.generateJSON = async () => { asked = true; await g.wait; throw new AiError('rate_limited'); };
    const errors: unknown[] = [];
    const onErr = (e: unknown) => { errors.push(e); };
    process.on('unhandledRejection', onErr);
    try {
      el('btnBible').click();
      await until(() => !!document.querySelector('#modal #bibleRules'));
      document.querySelector<HTMLButtonElement>('#modal [data-a="fill"]')!.click();
      await until(() => asked);
      document.querySelector<HTMLButtonElement>('#modal [data-a="close"]')!.click();
      await until(() => el('modal').hidden);
      g.open();
      await sleep(200);
      expect(errors).toEqual([]);
    } finally { process.off('unhandledRejection', onErr); hooks.generateJSON = null; }
  });
});

/* ================= #26 the 설정집 asks however it is closed ================= */
describe('#26 the 설정집 asks before unsaved entries go, however it is closed', () => {
  const openBibleWith = async (w: Work, name: string) => {
    await openFromLibrary(w);
    el('btnBible').click();
    await until(() => !!document.querySelector('#modal #bibleRules'));
    document.querySelector<HTMLButtonElement>('#modal [data-add="characters"]')!.click();
    const input = Array.from(document.querySelectorAll<HTMLInputElement>('#modal .bible-row[data-kind="characters"] input[data-f="name"]')).pop()!;
    input.value = name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const saved = async (w: Work, name: string) => (await bible.loadBible(w.series)).characters.some((c) => c.name === name);

  for (const [how, closeIt] of [['Esc', esc], ['a click outside', backdrop], ['Ctrl+K', () => key('k', { ctrlKey: true })]] as const) {
    it(`${how}: the question comes first, and 「저장」 keeps the entries`, async () => {
      const w = storyWork('B26');
      w.series = 'hunt26-' + w.id;
      hooks.realConfirm = true;
      try {
        await openBibleWith(w, '민지');
        closeIt();
        await sleep(50);
        expect(el('modal').hidden).toBe(false);
        expect(el('modal').textContent).toContain('설정집에 저장하지 않은 내용이 있어요');
        expect(await saved(w, '민지')).toBe(false);
        document.querySelector<HTMLButtonElement>('#modal [data-a="yes"]')!.click();
        await until(() => saved(w, '민지'));
        if (how === 'Ctrl+K') await until(() => !!document.getElementById('palInput')); // and then the quick run it asked for
      } finally { hooks.realConfirm = false; await closeAll(); }
    });
  }

  it('「버리기」 drops the entries; a 설정집 with nothing new closes at once', async () => {
    const w = storyWork('C26');
    w.series = 'hunt26-' + w.id;
    hooks.realConfirm = true;
    try {
      await openBibleWith(w, '수아');
      esc();
      await until(() => el('modal').textContent!.includes('저장할까요'));
      document.querySelector<HTMLButtonElement>('#modal [data-a="no"]')!.click();
      await until(() => el('modal').hidden);
      await sleep(50);
      expect(await saved(w, '수아')).toBe(false);
      el('btnBible').click();
      await until(() => !!document.querySelector('#modal #bibleRules'));
      esc();
      await sleep(50);
      expect(el('modal').hidden).toBe(true);
    } finally { hooks.realConfirm = false; await closeAll(); }
  });
});

declare global { interface Window { __cardnovel?: { work: () => Work } } }
