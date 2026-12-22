// Review 2, issue 1: what an imported work file (or Drive, or a work stored before the #21 fix) carries must not
// become markup in the 로고 워터마크, 게시 기록 · 성과 and 설정집 dialogs, the library or the trash.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced
// (the harness is the one in fix-app.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRAND, DEFAULTS, directionSig, newPost, newWork, normalizeWork, type PostRecord, type Work } from '../src/model';

const hooks = vi.hoisted(() => ({
  generateJSON: null as null | ((req: { tag?: string; maxTokens?: number; prompt: string }) => Promise<unknown>),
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
vi.mock('../src/ui/dom', async (orig) => {
  const m = await orig<typeof import('../src/ui/dom')>();
  // the 설정집 asks with askBox (null = closed without an answer): answered the same way as confirmBox here
  return { ...m, confirmBox: async () => (hooks.confirm ? hooks.confirm() : true), askBox: async () => (hooks.confirm ? hooks.confirm() : true) };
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
  w.style.directedFor = directionSig(w);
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
let store: typeof import('../src/store');
let library: typeof import('../src/library');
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
const closeModal = async () => { document.querySelector<HTMLButtonElement>('#modalBox [data-a="close"]')?.click(); await until(() => el('modal').hidden, 2000); };
/** Puts `file` in the library's 「가져오기」 file input, as picking it does. */
function importJSON(data: unknown) {
  const file = new File([JSON.stringify(data)], 'gift.cardnovel.json', { type: 'application/json' });
  const input = el<HTMLInputElement>('libFile');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
}
const raw = (x: unknown) => x as Record<string, unknown>;
const EVIL = (n: string) => `"><img src=x onerror="window.__${n}=1">`;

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
  library = await import('../src/library');
  bible = await import('../src/bible');
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
}, 30000);

/* ================= 로고 워터마크 ================= */
describe('the watermark of an imported work', () => {
  it('a size or opacity with markup in it adds no element to 로고 워터마크, and the work gets the default numbers', async () => {
    const w = storyWork('BRAND');
    w.id = 'xss2-brand';
    w.brand = { ...DEFAULT_BRAND };
    raw(w.brand).size = '14' + EVIL('bs');
    raw(w.brand).opacity = '0.7' + EVIL('bo');
    importJSON({ app: 'cardnovel', version: 1, work: w });
    await until(() => cur().id === 'xss2-brand');
    el('btnBrand').click();
    await until(() => !!document.querySelector('#modal #brSize'));
    try {
      expect(document.querySelector('#modal [onerror]')).toBeNull();
      expect(cur().brand).toEqual({ ...DEFAULT_BRAND });
    } finally {
      await closeModal();
    }
  });

  it('a watermark with markup that did not come through a file (one saved before this update) stays inside its attribute', async () => {
    await openFromLibrary(storyWork('BRAND2'));
    cur().brand = { ...DEFAULT_BRAND };
    raw(cur().brand).size = '14' + EVIL('bs2');
    raw(cur().brand).opacity = '0.7' + EVIL('bo2');
    el('btnBrand').click();
    await until(() => !!document.querySelector('#modal #brSize'));
    try {
      expect(document.querySelector('#modal [onerror]')).toBeNull();
    } finally {
      await closeModal();
      delete cur().brand;
    }
  });

  it('normalizeWork keeps a valid watermark as it is and puts the defaults in place of anything else', () => {
    const ok = storyWork('BRANDOK');
    ok.brand = { kind: 'logo', logo: 'data:image/png;base64,iVBORw0KGgo=', pos: 'bl', size: 9, opacity: 0.5, scope: 'ends' };
    expect(normalizeWork(JSON.parse(JSON.stringify(ok)), DEFAULTS).brand).toEqual(ok.brand);

    const bad = storyWork('BRANDBAD');
    bad.brand = { ...DEFAULT_BRAND };
    Object.assign(raw(bad.brand), { kind: 'logo"><b>', pos: '<i>', scope: 'all"', size: '12', opacity: Infinity });
    expect(normalizeWork(JSON.parse(JSON.stringify(bad)), DEFAULTS).brand).toEqual({ ...DEFAULT_BRAND });

    const notAnObject = storyWork('BRANDSTR');
    raw(notAnObject).brand = '<img src=x onerror=alert(1)>';
    expect(normalizeWork(JSON.parse(JSON.stringify(notAnObject)), DEFAULTS).brand).toBeUndefined();
  });
});

/* ================= 게시 기록 · 성과 ================= */
describe('the posting log of an imported work', () => {
  it('a number with markup in it adds no element to 게시 기록, and comes in as not entered', async () => {
    const w = storyWork('POSTS');
    w.id = 'xss2-posts';
    w.posts = [{ ...newPost(Date.UTC(2026, 10, 3, 12)), reach: 1000 }];
    raw(w.posts[0]).likes = '5' + EVIL('pl');
    importJSON({ app: 'cardnovel', version: 1, work: w });
    await until(() => cur().id === 'xss2-posts');
    el('btnPosts').click();
    await until(() => !!document.querySelector('#modal .post-rec'));
    try {
      expect(document.querySelector('#modal [onerror]')).toBeNull();
      expect(cur().posts![0].likes).toBeNull();
      expect(cur().posts![0].reach).toBe(1000);
    } finally {
      await closeModal();
    }
  });

  it('a number with markup that did not come through a file stays inside its attribute', async () => {
    await openFromLibrary(storyWork('POSTS2'));
    cur().posts = [newPost(Date.UTC(2026, 10, 3, 12))];
    raw(cur().posts![0]).saves = '7' + EVIL('ps');
    el('btnPosts').click();
    await until(() => !!document.querySelector('#modal .post-rec'));
    try {
      expect(document.querySelector('#modal [onerror]')).toBeNull();
    } finally {
      await closeModal();
      cur().posts = [];
    }
  });

  it('normalizeWork keeps valid posts as they are and cleans what a file may carry', () => {
    const ok = storyWork('POSTOK');
    ok.posts = [
      { ...newPost(Date.UTC(2026, 10, 3, 12), ['#카드소설', '#막차']), reach: 1000, likes: 50, saves: 10, url: 'https://www.instagram.com/p/x', note: '스토리에도 올림' },
      { ...newPost(Date.UTC(2026, 10, 4, 21)), kind: 'reels' },
    ];
    expect(normalizeWork(JSON.parse(JSON.stringify(ok)), DEFAULTS).posts).toEqual(ok.posts);

    const bad = storyWork('POSTBAD');
    const p = { ...newPost(5, ['#밤']), reach: 10 } as PostRecord;
    Object.assign(raw(p), { kind: 'feed"><b>', likes: '3', comments: NaN, shares: -2, follows: { n: 1 }, url: 7, note: ['x'], tags: ['#밤', 3, '<b>'], id: 9 });
    raw(bad).posts = [p, '<img src=x onerror=alert(1)>', null];
    const n = normalizeWork(JSON.parse(JSON.stringify(bad)), DEFAULTS);
    expect(n.posts).toHaveLength(1);
    const q = n.posts![0];
    expect(q.kind).toBe('feed');
    expect([q.reach, q.likes, q.comments, q.saves, q.shares, q.follows]).toEqual([10, null, null, null, null, null]);
    expect(q.url).toBe('');
    expect(q.note).toBe('');
    expect(q.tags).toEqual(['#밤', '<b>']);
    expect(typeof q.id).toBe('string');
    expect(q.id).not.toBe('');
    expect(q.at).toBe(5);

    const notAList = storyWork('POSTSTR');
    raw(notAList).posts = '<img src=x onerror=alert(1)>';
    expect(normalizeWork(JSON.parse(JSON.stringify(notAList)), DEFAULTS).posts).toBeUndefined();
  });
});

/* ================= 설정집 ================= */
describe('the series bible a work carries', () => {
  it('a newer bible from a work file is cleaned before it is kept: its 설정집 adds no element of its own', async () => {
    const series = 'XSS 시리즈';
    const w = storyWork('BIBLE');
    w.series = series;
    w.seriesBible = {
      series,
      characters: [{ name: '민지', desc: '막차 기사' }],
      places: [],
      rules: '막차는 밤 11시 40분',
      threads: [{ text: '빨간 우산', status: 'open', episode: 2 }, { text: '두 번째 떡밥', status: 'closed' }],
      updatedAt: Date.now() + 3600_000,
    };
    Object.assign(raw(w.seriesBible.threads[0]), { episode: '2' + EVIL('be'), status: 'open' + EVIL('bst') });
    Object.assign(raw(w.seriesBible.threads[1]), { episode: 3 });
    await openFromLibrary(w); // a work from a file or Drive, opened later: its newer bible becomes the series bible
    const kept = await bible.loadBible(series);
    expect(kept.threads.map((t) => [t.text, t.status, t.episode])).toEqual([['빨간 우산', 'open', undefined], ['두 번째 떡밥', 'closed', 3]]);
    expect(kept.characters).toEqual([{ name: '민지', desc: '막차 기사' }]);
    expect(kept.rules).toBe('막차는 밤 11시 40분');
    hooks.confirm = async () => false;
    el('btnBible').click();
    await until(() => document.querySelectorAll('#modal .bible-row.thread').length === 2);
    try {
      expect(document.querySelector('#modal [onerror]')).toBeNull();
    } finally {
      await closeModal();
      hooks.confirm = null;
    }
  });

  it('a bible stored before this update (or a thread the AI found) shows its episode inside the attribute', async () => {
    const series = 'XSS 옛 시리즈';
    const w = storyWork('BIBLEOLD');
    w.series = series;
    await openFromLibrary(w);
    hooks.generateJSON = async (req) => {
      if (req.tag !== 'bible') throw new Error('unexpected ' + req.tag);
      return { characters: [], places: [], rules: '', threads: [{ text: 'AI가 찾은 떡밥', status: 'open', episode: '4' + EVIL('ai') }] };
    };
    hooks.confirm = async () => false;
    el('btnBible').click();
    await until(() => !!document.querySelector('#modal [data-a="fill"]'));
    try {
      document.querySelector<HTMLButtonElement>('#modal [data-a="fill"]')!.click();
      await until(() => document.querySelectorAll('#modal .bible-row.thread').length === 1);
      expect(document.querySelector('#modal [onerror]')).toBeNull();
    } finally {
      await closeModal();
      hooks.generateJSON = null;
      hooks.confirm = null;
    }
  });

  it('a bad bible copy (no series name, not an object) changes nothing and does not stop the work from opening', async () => {
    const series = 'XSS 빈 시리즈';
    const a = storyWork('BIBLEBAD');
    a.series = series;
    raw(a).seriesBible = '<img src=x onerror=alert(1)>';
    await openFromLibrary(a);
    const b = storyWork('BIBLEBAD2');
    b.series = series;
    raw(b).seriesBible = { series: 5, threads: 'x', updatedAt: Date.now() + 3600_000 };
    await openFromLibrary(b);
    expect((await bible.loadBible(series)).updatedAt).toBe(0);
  });
});

/* ================= the library and the trash ================= */
describe('a stored work with markup in its episode', () => {
  it('a library or trash entry shows it as text', async () => {
    const a = storyWork('LIBEP'); raw(a).episode = '2' + EVIL('le');
    const b = storyWork('TREP'); raw(b).episode = '3' + EVIL('te');
    await store.works.put(a);
    await library.moveToTrash(b);
    el('btnLibrary').click();
    try {
      await until(() => !!document.querySelector(`.work[data-id="${a.id}"]`));
      expect(document.querySelector('#modal [onerror]')).toBeNull();
      expect(document.querySelector(`.work[data-id="${a.id}"] .ep`)!.textContent).toContain('onerror');
      document.querySelector<HTMLButtonElement>('#modal [data-a="trash"]')!.click();
      await until(() => !!document.querySelector(`[data-tid="${b.id}"]`));
      expect(document.querySelector('#modal [onerror]')).toBeNull();
    } finally {
      await closeModal();
      await store.works.del(a.id);
      await library.dropFromTrash(b.id);
    }
  });
});
