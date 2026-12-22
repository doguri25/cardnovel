// Review of the hunt fixes, part 2: the 설정집's question closed without an answer, a late close() of a dialog
// another one replaced, undo after 연출 정리, 「후보」 next to 「모든 그림 그리기」, and the Gemini helper's
// 「카드에 넣기」 finishing after it closed.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced
// (the harness is the one in fix-app.test.ts and hunt-modal.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULTS, directionSig, newWork, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
  drawCard: null as null | ((w: { id: string; cards: { id: string; text: string; scene: string }[] }, i: number, variant?: string, signal?: AbortSignal) => Promise<{ img?: string; svg?: string }>),
  confirm: null as null | (() => Promise<boolean>),
  /** the real question window instead of the stand-in */
  realConfirm: false,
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
    set src(v: string) { this.s = v; setTimeout(() => this.onload?.(), hooks.imageDelay); }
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
let dom: typeof import('../src/ui/dom');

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
  dom = await import('../src/ui/dom');
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
}, 30000);

/* ================= helpers for dialogs ================= */
const heading = () => (el('modal').hidden ? '' : document.querySelector('#modal h2')?.textContent ?? '');
const key = (k: string, mods: KeyboardEventInit = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
const esc = () => key('Escape');
const ctrlK = () => key('k', { ctrlKey: true });
const backdrop = () => {
  el('modal').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  el('modal').dispatchEvent(new MouseEvent('click', { bubbles: true }));
};
const asking = () => !el('modal').hidden && (el('modal').textContent ?? '').includes('설정집에 저장하지 않은 내용이 있어요');
const answer = (a: 'yes' | 'no') => document.querySelector<HTMLButtonElement>(`#modal [data-a="${a}"]`)!.click();
/** Closes whatever dialog is open. */
async function closeAll() {
  for (let n = 0; n < 5 && !el('modal').hidden; n++) {
    if (asking()) answer('no'); else esc();
    await sleep(30);
  }
  await until(() => el('modal').hidden, 2000);
}
/** Promise rejections nothing handled while the test ran (the app shows 「잠깐 문제가 생겼어요」 for these). */
function unhandled() {
  const seen: string[] = [];
  const on = (e: unknown) => { seen.push(String((e as Error)?.message ?? e)); };
  process.on('unhandledRejection', on);
  return { seen, stop: () => { process.off('unhandledRejection', on); } };
}

/* ================= 2: the 설정집's question closed without an answer ================= */
describe('2 · the 설정집 question closed without an answer keeps the entries', () => {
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
  const names = () => Array.from(document.querySelectorAll<HTMLInputElement>('#modal .bible-row[data-kind="characters"] input[data-f="name"]')).map((i) => i.value);

  for (const [how, dismiss] of [['Esc', esc], ['a click outside', backdrop], ['Ctrl+K', ctrlK]] as const) {
    it(`${how} on the question goes back to the 설정집 with the entry still in it`, async () => {
      const w = storyWork('Q2');
      w.series = 'review2-' + w.id;
      hooks.realConfirm = true;
      const errors = unhandled();
      try {
        await openBibleWith(w, '민지');
        esc();
        await until(asking);
        dismiss();
        await sleep(100);
        expect(heading()).toContain('설정집');
        expect(names()).toContain('민지');
        expect(document.getElementById('palInput')).toBeNull();
        expect(await saved(w, '민지')).toBe(false);
        // still unsaved: closing asks again, and 「저장」 keeps it
        esc();
        await until(asking);
        answer('yes');
        await until(() => saved(w, '민지'));
        expect(errors.seen).toEqual([]);
      } finally { errors.stop(); hooks.realConfirm = false; await closeAll(); }
    });
  }

  it('another dialog taking the window from the question keeps the entries (saved)', async () => {
    const w = storyWork('R2');
    w.series = 'review2-' + w.id;
    hooks.realConfirm = true;
    try {
      await openBibleWith(w, '수아');
      esc();
      await until(asking);
      const closeOther = dom.openModal('<h2>다른 창</h2>');
      await until(() => saved(w, '수아'));
      expect(heading()).toBe('다른 창');
      closeOther();
    } finally { hooks.realConfirm = false; await closeAll(); }
  });

  it('「버리기」 still drops the entries', async () => {
    const w = storyWork('S2');
    w.series = 'review2-' + w.id;
    hooks.realConfirm = true;
    try {
      await openBibleWith(w, '하린');
      esc();
      await until(asking);
      answer('no');
      await until(() => el('modal').hidden);
      await sleep(50);
      expect(await saved(w, '하린')).toBe(false);
    } finally { hooks.realConfirm = false; await closeAll(); }
  });
});

/* ================= 6: a late close() ================= */
describe('6 · a late close() leaves the dialog open now alone', () => {
  it('closing a dialog another one already replaced does not hide that one', async () => {
    const closeA = dom.openModal('<h2>A</h2>');
    const closeB = dom.openModal('<h2>B</h2>');
    try {
      closeA();
      expect(el('modal').hidden).toBe(false);
      expect(heading()).toBe('B');
    } finally { closeB(); }
  });

  it('Ctrl+K right after the library\'s 「열기」: the quick run stays open once the work has opened', async () => {
    const w = storyWork('K6');
    await store.works.put(w);
    el('btnLibrary').click();
    const sel = `.work[data-id="${w.id}"] [data-a="open"]`;
    await until(() => !!document.querySelector(sel));
    try {
      document.querySelector<HTMLButtonElement>(sel)!.click();
      ctrlK();
      await until(() => cur().id === w.id);
      await sleep(150);
      expect(el('modal').hidden).toBe(false);
      expect(document.getElementById('palInput')).not.toBeNull();
      // and it closes and opens again as usual
      esc();
      await until(() => el('modal').hidden);
      ctrlK();
      await until(() => !el('modal').hidden && !!document.getElementById('palInput'));
    } finally { await closeAll(); }
  });
});

/* ================= 7: undo after 연출 정리 ================= */
describe('7 · undo after 연출 정리', () => {
  it('puts back the looks it wrote, with the scenes', async () => {
    const w = storyWork('U7');
    w.style.characters = 'Jisu: a woman in her 20s, yellow raincoat.';
    w.style.charactersByWriter = false;
    w.style.directedFor = 'old';
    await openFromLibrary(w);
    hooks.generateJSON = async (req) => {
      if (req.tag !== 'direct') throw new Error('not asked in this test');
      return { characters: 'Minho: a Korean man in his 40s, navy uniform.', scenes: Array.from({ length: 19 }, (_, i) => ({ card: i + 1, scene: `Directed ${i + 1}` })) };
    };
    try {
      el('btnDirect').click();
      await until(() => cur().cards[5].scene === 'Directed 6' && cur().style.characters.includes('Minho'));
      el('btnUndo').click();
      await sleep(50);
      expect(cur().cards[5].scene).toBe('Scene 6');
      expect(cur().style.characters).toBe('Jisu: a woman in her 20s, yellow raincoat.');
      expect(cur().style.charactersByWriter).toBe(false);
      expect(el<HTMLTextAreaElement>('styleChars').value).toBe('Jisu: a woman in her 20s, yellow raincoat.');
    } finally { hooks.generateJSON = null; }
  });

  it('an undo of a later change leaves looks typed since alone', async () => {
    await openFromLibrary(storyWork('V7'));
    const t = row(3).querySelector<HTMLTextAreaElement>('textarea[data-f="text"]')!;
    t.value = '바뀐 글';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    const chars = el<HTMLTextAreaElement>('styleChars');
    chars.value = 'Jisu: short hair.';
    chars.dispatchEvent(new Event('input', { bubbles: true }));
    el('btnUndo').click();
    await sleep(50);
    expect(cur().cards[3].text).not.toBe('바뀐 글');
    expect(cur().style.characters).toBe('Jisu: short hair.');
  });
});

/* ================= 4: 「후보」 next to 「모든 그림 그리기」 ================= */
describe('4 · 「후보」 while 「모든 그림 그리기」 runs', () => {
  it('the 후보 step does not take off the busy mark of the card the run is drawing', async () => {
    await openFromLibrary(storyWork('P4'));
    const id = cur().cards[10].id;
    const cover = gate(), card = gate(), cost = gate();
    const started = new Set<string>();
    hooks.drawCard = async (w, i, variant) => {
      const c = w.cards[i];
      const svg = { svg: `<svg xmlns="http://www.w3.org/2000/svg" data-card="${i}" data-v="${variant ?? 'run'}"/>` };
      if (variant) return svg; // the candidates
      started.add(c.id);
      if (i === 0) await cover.wait;
      if (c.id === id) await card.wait;
      return svg;
    };
    hooks.confirm = () => Promise.resolve(true);
    try {
      el('btnArtAll').click();
      await until(() => started.has(cur().cards[0].id));
      // 「후보」 on card 11 before the run gets to it; the cost question stays open
      hooks.confirm = () => cost.wait.then(() => true);
      row(10).querySelector<HTMLButtonElement>('[data-act="cands"]')!.click();
      await sleep(30);
      // meanwhile the run gets to card 11
      cover.open();
      await until(() => started.has(id));
      await until(() => !!row(10).querySelector<HTMLButtonElement>('[data-act="ai"]')?.disabled);
      cost.open();
      await until(() => heading() === '11번 카드 후보');
      await sleep(50);
      // still drawn by the run: no second paid request from 「AI 그림」
      expect(row(10).querySelector<HTMLButtonElement>('[data-act="ai"]')!.disabled).toBe(true);
      expect(row(10).querySelector('.pic')!.classList.contains('busy')).toBe(true);
    } finally {
      cover.open(); card.open(); cost.open();
      hooks.confirm = null;
      await until(() => el('btnArtStop').hidden);
      hooks.drawCard = null;
      await closeAll();
    }
  });
});

/* ================= Nit: the Gemini helper's 「카드에 넣기」 after it closed ================= */
describe('the Gemini helper\'s 「카드에 넣기」 finishing after it closed', () => {
  const png = (name: string, lastModified: number) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png', lastModified });

  it('tells the writer how many went in', async () => {
    await openFromLibrary(storyWork('G'));
    el('btnGeminiApp').click();
    await until(() => !!document.querySelector('#modal #gxFiles'));
    hooks.imageDelay = 120;
    try {
      const input = document.querySelector<HTMLInputElement>('#modal #gxFiles')!;
      Object.defineProperty(input, 'files', { value: [png('g0.png', 1), png('g1.png', 2), png('g2.png', 3)], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => document.querySelectorAll('#modal .gx-review select').length === 3);
      document.querySelector<HTMLButtonElement>('#modal [data-a="apply"]')!.click();
      await sleep(50);
      esc();
      await until(() => el('modal').hidden);
      await until(() => cur().cards.filter((c) => c.imgSource === 'gemini-app').length === 3);
      await sleep(100);
      expect(el('toast').textContent).toContain('그림 3장을 카드에 넣었어요');
    } finally { hooks.imageDelay = 0; await closeAll(); }
  });
});

declare global { interface Window { __cardnovel?: { work: () => Work } } }
