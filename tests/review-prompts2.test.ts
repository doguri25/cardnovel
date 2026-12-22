// Review follow-ups on picture prompts and 연출 정리: people named by a role (「The Driver」) are found in their scenes
// again, and a work directed before 소제목 and speakers were left out of directionSig is not directed again.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced
// (the harness is the one in hunt-prompts.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError } from '../src/ai/providers';
import { canvaPrompt, scenePeople } from '../src/ai/prompts';
import { geminiCardPrompt } from '../src/geminiapp';
import { DEFAULTS, directionSig, newWork, normalizeWork, textSig, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
  drawCard: null as null | ((w: { id: string; cards: { id: string; text: string; scene: string }[] }, i: number, variant?: string) => Promise<{ img?: string; svg?: string }>),
  confirm: null as null | (() => Promise<boolean>),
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

// longer than until()'s own limit, so a test that waits in vain ends (and puts its AI stand-ins back) before the next one starts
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

/** directionSig as desktop 0.3.5 wrote it: every card but the last, 소제목 and speakers included. */
const oldDirectionSig = (w: Work): string => textSig({ ...w, cards: w.cards.filter((c) => c.kind !== 'outro') });

/** A work directed by 0.3.5 that has a body 소제목 and a quote speaker. */
function directedBefore(name: string): Work {
  const w = storyWork(name);
  w.cards[7].title = '그날 밤';
  w.cards[8].layout = 'quote';
  w.cards[8].title = '지수';
  w.style.directedFor = oldDirectionSig(w);
  return w;
}

/* ================= prompts ================= */
describe('people named by a role', () => {
  const withPeople = (characters: string): Work => { const w = newWork(DEFAULTS); w.style.characters = characters; return w; };
  const names = (w: Work, scene: string) => scenePeople(w, scene).people.map((p) => p.name);
  const MINJI = 'Minji: a Korean girl of 17 in a school uniform.';
  const DRIVER = 'a Korean man in his 60s, grey cap';

  it('are in the scenes that name their role, whatever its case', () => {
    const w = withPeople(`${MINJI} The Driver: ${DRIVER}.`);
    expect(names(w, 'The driver watches Minji in the rear-view mirror.')).toEqual(['Minji', 'The Driver']);
    expect(names(w, 'Minji pays; the driver does not look up.')).toEqual(['Minji', 'The Driver']);
    // the role without its article finds them too
    expect(names(w, 'Minji nods to her driver.')).toEqual(['Minji', 'The Driver']);
    const bus = withPeople(`${MINJI} Bus Driver: ${DRIVER}.`);
    expect(names(bus, 'The bus driver stares at Minji.')).toEqual(['Minji', 'Bus Driver']);
  });

  it('get their look in the Canva AI prompt and the Gemini app prompt', () => {
    const w = withPeople(`${MINJI} The Driver: ${DRIVER}.`);
    w.cards[3].text = '기사는 백미러로 민지를 지켜봤다.';
    w.cards[3].scene = 'The driver watches Minji in the rear-view mirror.';
    w.cards[3].sceneFor = w.cards[3].text;
    expect(canvaPrompt(w, 3)).toContain(`The Driver: ${DRIVER}.`);
    expect(geminiCardPrompt(w, 3)).toContain(`- The Driver: ${DRIVER}.`);
  });

  it('are not pulled into scenes about someone else by a word of the role', () => {
    const w = withPeople(`${MINJI} The Driver: ${DRIVER}. Bus Driver: a Korean woman in her 30s, a blue vest.`);
    // "the" and "bus" alone name no one; "driver" belongs to both, so only the whole role says which
    expect(names(w, 'Minji sits alone at the bus stop under the streetlight.')).toEqual(['Minji']);
    expect(names(w, 'The bus driver stares at Minji.')).toEqual(['Minji', 'Bus Driver']);
  });
});

/* ================= 연출 정리 done by 0.3.5 ================= */
describe('a work directed before 소제목 and speakers were left out of directionSig', () => {
  it('still reads as directed for the same words when it is loaded', () => {
    const w = normalizeWork(directedBefore('L'), DEFAULTS);
    expect(w.style.directedFor).toBe(directionSig(w));
  });

  it('is due again when its words changed since', () => {
    const old = directedBefore('L2');
    old.cards[5].text = '전혀 다른 장면이 되었다.';
    const w = normalizeWork(old, DEFAULTS);
    expect(w.style.directedFor).not.toBe(directionSig(w));
  });
});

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
let store: typeof import('../src/store');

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
const drawing = () => !el('btnArtStop').hidden;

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

describe('모든 그림 그리기 on a work directed by 0.3.5 with a 소제목 and a speaker', () => {
  it('does not pay for 연출 정리 again', async () => {
    await openFromLibrary(directedBefore('O'));
    const tags: string[] = [];
    hooks.generateJSON = async (req) => { tags.push(req.tag ?? ''); throw new AiError('empty'); };
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    try {
      el<HTMLButtonElement>('btnArtAll').click();
      await until(() => !drawing() && cur().cards.filter((c) => c.svg).length === 19, 15000);
      expect(tags).not.toContain('direct');
      expect(cur().cards[5].scene).toBe('Scene 6');
    } finally { hooks.generateJSON = null; hooks.drawCard = null; }
  });
});
