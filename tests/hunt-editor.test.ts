// Editor data: a work file that carries markup, the last page of a split manuscript, two works deleted at once,
// story text typed while composing, copies and the posting log, and which work 「다음 회 만들기」 continues from.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced (harness from fix-app.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError } from '../src/ai/providers';
import { DEFAULT_BRAND, DEFAULTS, directionSig, newPost, newWork, normalizeWork, type Work } from '../src/model';
import { splitManuscript } from '../src/parse';
import { collectRows } from '../src/posts';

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
let library: typeof import('../src/library');
let versions: typeof import('../src/versions');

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
const closeModal = async () => { document.querySelector<HTMLButtonElement>('#modalBox [data-a="close"]')?.click(); await until(() => el('modal').hidden, 2000); };
/** Puts `file` in the library's 「가져오기」 file input, as picking it does. */
function importJSON(data: unknown) {
  const file = new File([JSON.stringify(data)], 'gift.cardnovel.json', { type: 'application/json' });
  const input = el<HTMLInputElement>('libFile');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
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
  library = await import('../src/library');
  versions = await import('../src/versions');
  await import('../src/main');
  await until(() => document.querySelectorAll('.card-row').length === 20);
}, 30000);

/* ================= #21 a work file that carries markup ================= */
describe('a work file that carries markup', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

  it('importing it adds no element or handler of its own to the page; the bad pictures and theme are dropped', async () => {
    const w = storyWork('XSS');
    w.id = 'xss-import';
    w.cards[1].img = 'x" onerror="window.__x=1';
    w.cards[2].img = 'data:image/png;base64,AAAA" onerror="window.__x2=1';
    w.style.refImage = 'javascript:alert(1)';
    w.theme = 'custom';
    w.customTheme = { id: 'evil', name: '악', bg: ['#000000', '#111111'], text: '#ffffff', accent: '#fff"><img src=x onerror="window.__y=1">', font: 'Noto Sans KR', deco: 'glow' };
    (w as unknown as Record<string, unknown>).episode = '<img src=x onerror="window.__e=1">';
    importJSON({ app: 'cardnovel', version: 1, work: w });
    await until(() => cur().id === 'xss-import');
    await until(() => el('toast').textContent!.includes('가져왔어요'));
    expect(document.querySelector('[onerror]')).toBeNull();
    expect(el('themes').querySelector('img')).toBeNull();
    expect(row(1).querySelector('.pic img')).toBeNull();
    expect(cur().cards[1].img).toBeUndefined();
    expect(cur().cards[2].img).toBeUndefined();
    expect(cur().style.refImage).toBeUndefined();
    expect(cur().customTheme).toBeUndefined();
    expect(cur().theme).toBe('fog');
    expect(cur().episode).toBeUndefined();
    // and what is stored (opened again on every start) is the cleaned work
    const stored = (await store.works.get('xss-import'))!;
    expect(stored.cards[1].img).toBeUndefined();
    expect(stored.customTheme).toBeUndefined();
  });

  it('a valid work keeps every picture and colour as it was', () => {
    const w = storyWork('OK');
    w.cards[1].img = png;
    w.cards[2].img = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    w.cards[3].svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>"따옴표"</text></svg>';
    w.style.refImage = 'data:image/webp;base64,UklGRg==';
    w.thumb = 'data:image/jpeg;base64,/9j/';
    w.brand = { ...DEFAULT_BRAND, kind: 'logo', logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' };
    w.finished = { designId: 'D1', images: [png, png], at: 1, on: true };
    w.theme = 'custom';
    w.customTheme = { id: 't1', name: '내 테마', bg: ['#112233', '#445566'], text: '#EEEEEE', accent: '#ff8800', font: 'Noto Sans KR', deco: 'glow' };
    w.episode = 3;
    const n = normalizeWork(JSON.parse(JSON.stringify(w)), DEFAULTS);
    expect(n.cards[1].img).toBe(png);
    expect(n.cards[2].img).toBe(w.cards[2].img);
    expect(n.cards[3].svg).toBe(w.cards[3].svg);
    expect(n.style.refImage).toBe(w.style.refImage);
    expect(n.thumb).toBe(w.thumb);
    expect(n.brand).toEqual(w.brand);
    expect(n.finished).toEqual(w.finished);
    expect(n.theme).toBe('custom');
    expect(n.customTheme).toEqual(w.customTheme);
    expect(n.episode).toBe(3);
  });

  it('a thumbnail, logo or Canva page that is not an image is dropped', () => {
    const w = storyWork('BAD');
    w.thumb = '"><script>alert(1)</script>';
    w.brand = { ...DEFAULT_BRAND, kind: 'logo', logo: 'https://tracker.example/x.png' };
    w.finished = { designId: 'D1', images: [png, 'x" onerror="alert(1)'], at: 1, on: true };
    const n = normalizeWork(JSON.parse(JSON.stringify(w)), DEFAULTS);
    expect(n.thumb).toBeUndefined();
    expect(n.brand?.logo).toBeUndefined();
    expect(n.finished).toBeUndefined();
  });

  it('a picture or colour with a quote in it stays inside its attribute (also on a work that did not come through a file)', async () => {
    await openFromLibrary(storyWork('ESC'));
    const bad = 'data:image/png;base64,AAAA" onerror="window.__z=1';
    cur().cards[0].img = bad;
    cur().cards[3].img = bad;
    cur().theme = 'custom';
    cur().customTheme = { id: 'esc', name: 'esc', bg: ['#000000" onclick="window.__c=1', '#111111'], text: '#ffffff', accent: '#fff" onmouseover="window.__m=1', font: 'Noto Sans KR', deco: 'glow' };
    cur().style.refImage = bad;
    const preset = el<HTMLSelectElement>('stylePreset'); // a new art style keeps the character picture and shows it again
    preset.value = 'webtoon';
    preset.dispatchEvent(new Event('change'));
    document.querySelector<HTMLButtonElement>('#ratioSeg button[data-v="4:5"]')!.click();
    try {
      expect(document.querySelector('[onerror], [onclick], [onmouseover]')).toBeNull();
      expect(row(3).querySelector('.pic img')!.getAttribute('src')).toBe(bad);
      expect(el('refPic').querySelector('img')!.getAttribute('src')).toBe(bad);
      expect(el('themes').querySelector<HTMLElement>('button.mine')!.getAttribute('style')).toContain('onmouseover');
    } finally {
      document.querySelector<HTMLButtonElement>('#ratioSeg button[data-v="1:1"]')!.click();
    }
  });

  it('a library or trash entry\'s picture stays inside its attribute', async () => {
    const bad = 'data:image/jpeg;base64,AAAA" onerror="window.__t=1';
    const a = storyWork('LIBX'); a.thumb = bad;
    const b = storyWork('TRX'); b.thumb = bad;
    await store.works.put(a);
    await library.moveToTrash(b);
    el('btnLibrary').click();
    try {
      await until(() => !!document.querySelector(`.work[data-id="${a.id}"]`));
      expect(document.querySelector('#modal [onerror]')).toBeNull();
      expect(document.querySelector(`.work[data-id="${a.id}"] img`)!.getAttribute('src')).toBe(bad);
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

/* ================= #25 a split manuscript's last page ================= */
describe('나눈 원고 and its last page', () => {
  const cover = '표지\n젖지 않은 우산\n비 오는 밤, 우산꽂이에 우산이 하나 남았다.';
  const pages = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}페이지\n${i + 1}번째 장면에서 지호는 우산꽂이를 다시 보았다.`).join('\n\n');

  it('a closing 「끝.」 line does not erase the last page', () => {
    const r = splitManuscript(`${cover}\n\n${pages(18)}\n\n마지막 페이지\n그런데 민서는 왜 열쇠를 숨겼을까?\n\n끝.`);
    expect(r.outro).toBe('그런데 민서는 왜 열쇠를 숨겼을까?');
    expect(r.body).toHaveLength(18);
    expect(r.changes).toEqual([]);
  });

  it('an 에필로그 before the last page becomes a body page instead of vanishing', () => {
    const r = splitManuscript(`${cover}\n\n${pages(17)}\n\n에필로그\n일 년 뒤, 지호는 그 편의점을 다시 찾았다.\n\n마지막 페이지\n당신이라면 어떻게 했을까?`);
    expect(r.outro).toBe('당신이라면 어떻게 했을까?');
    expect(r.body.map((b) => b.text)).toContain('일 년 뒤, 지호는 그 편의점을 다시 찾았다.');
    expect(r.body.every((b) => b.text.trim())).toBe(true);
    expect(r.changes).toEqual([]);
  });

  it('an 에필로그 at the very end is still the last card', () => {
    const r = splitManuscript(`${cover}\n\n${pages(18)}\n\n에필로그\n일 년 뒤, 지호는 그 편의점을 다시 찾았다.`);
    expect(r.outro).toBe('일 년 뒤, 지호는 그 편의점을 다시 찾았다.');
    expect(r.body).toHaveLength(18);
  });
});

/* ================= #22 two works deleted in quick succession ================= */
describe('deleting two works quickly in 보관함', () => {
  it('both end up in the trash', async () => {
    const a = storyWork('DA'), b = storyWork('DB');
    // a big work: writing it into the trash takes a while
    a.cards.forEach((c, i) => { if (c.kind !== 'outro') c.img = 'data:image/png;base64,' + String(i).repeat(100_000); });
    await store.works.put(a);
    await store.works.put(b);
    el('btnLibrary').click();
    try {
      await until(() => !!document.querySelector(`.work[data-id="${a.id}"] [data-a="del"]`) && !!document.querySelector(`.work[data-id="${b.id}"] [data-a="del"]`));
      document.querySelector<HTMLButtonElement>(`.work[data-id="${a.id}"] [data-a="del"]`)!.click();
      document.querySelector<HTMLButtonElement>(`.work[data-id="${b.id}"] [data-a="del"]`)!.click();
      const t0 = Date.now();
      while (Date.now() - t0 < 5000 && ((await store.works.get(a.id)) || (await store.works.get(b.id)))) await sleep(20);
      await sleep(100);
      const ids = (await library.listTrash()).map((e) => e.id);
      expect(ids).toContain(a.id);
      expect(ids).toContain(b.id);
    } finally { await closeModal(); }
  });
});

/* ================= #23 story text typed while 카드로 만들기 runs ================= */
describe('카드로 만들기 while the writer adds to the story', () => {
  const answer = () => ({
    title: 'AI 제목', hook: 'AI 훅',
    cards: Array.from({ length: 18 }, (_, i) => ({ text: `AI가 쓴 본문 ${i + 1}. 지수는 엘리베이터 버튼을 다시 눌렀다.`, scene: `AI scene ${i + 1}` })),
    outro: '다음 화에서 만나요', caption: 'AI 캡션', hashtags: ['미스터리'], summary: 'AI 요약',
  });
  const composing = () => el<HTMLButtonElement>('btnCompose').disabled;

  it('keeps the words added to the story box while the AI wrote', async () => {
    const A = await openFromLibrary(storyWork('ST'));
    const g = gate();
    hooks.generateJSON = async (req) => { await g.wait; if (req.tag === 'compose') return answer(); throw new AiError('upstream'); };
    try {
      const ta = el<HTMLTextAreaElement>('story');
      ta.value = '어느 밤, 지수는 낡은 엘리베이터에 갇혔다. 13층 버튼이 혼자 켜졌다.';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      el<HTMLButtonElement>('btnCompose').click();
      await until(() => composing());
      ta.value += '\n그런데 그 우산의 주인은 이미 죽은 사람이었다.';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      g.open();
      await until(() => !composing());
      expect(cur().cards[1].text).toContain('AI가 쓴 본문 1');
      expect(el<HTMLTextAreaElement>('story').value).toContain('이미 죽은 사람이었다');
      expect(cur().source.text).toContain('이미 죽은 사람이었다');
      expect(el('composeStatus').textContent).toContain('고친 이야기');
      await sleep(1500); // the autosave
      expect((await store.works.get(A.id))!.source.text).toContain('이미 죽은 사람이었다');
    } finally { hooks.generateJSON = null; }
  });
});

/* ================= #27 copies and the posting log ================= */
describe('a copy of a work and the posting log', () => {
  const logged = (w: Work) => { w.posts = [{ ...newPost(Date.UTC(2026, 10, 3, 12), ['#카드소설', '#막차']), reach: 1000, likes: 50, saves: 10 }]; return w; };

  it('a library 사본 starts without the original\'s posts, so the numbers are counted once', async () => {
    const w = logged(storyWork('PC'));
    await store.works.put(w);
    const before = new Set((await store.works.all()).map((x) => x.id));
    el('btnLibrary').click();
    try {
      const sel = `.work[data-id="${w.id}"] [data-a="copy"]`;
      await until(() => !!document.querySelector(sel));
      document.querySelector<HTMLButtonElement>(sel)!.click();
      let copy: Work | undefined;
      for (const t0 = Date.now(); !copy && Date.now() - t0 < 5000; await sleep(20)) copy = (await store.works.all()).find((x) => !before.has(x.id));
      expect(copy!.name).toContain('사본');
      expect(copy!.posts ?? []).toEqual([]);
      expect(collectRows([w, copy!])).toHaveLength(1);
      expect((await store.works.get(w.id))!.posts).toHaveLength(1);
    } finally { await closeModal(); }
  });

  it('a version opened as a copy starts without the posts too', async () => {
    const A = await openFromLibrary(logged(storyWork('PV')));
    await versions.saveVersion(cur(), 'manual', '올린 판');
    el('btnVersions').click();
    await until(() => !!document.querySelector('#modal .version [data-a="copy"]'));
    document.querySelector<HTMLButtonElement>('#modal .version [data-a="copy"]')!.click();
    await until(() => cur().id !== A.id && el('modal').hidden);
    expect(cur().name).toContain('버전 사본');
    expect(cur().posts ?? []).toEqual([]);
    expect((await store.works.get(A.id))!.posts).toHaveLength(1);
  });
});

/* ================= #24 which work 「다음 회 만들기」 continues from ================= */
describe('다음 회 만들기 in a series with one-off stories', () => {
  const S = 'S24시리즈';
  const mk = (name: string, episode: number, updatedAt: number, prompt: string) => {
    const w = storyWork(name);
    w.series = S;
    if (episode) w.episode = episode; else delete w.episode;
    w.updatedAt = updatedAt;
    w.style.prompt = prompt;
    w.summary = `${name} 줄거리`; // nothing to summarize first
    return w;
  };

  it('the library button continues from the latest numbered episode and leaves the one-offs un-numbered', async () => {
    const ep1 = mk('EP1', 1, 1000, 'style-ep1'), ep2 = mk('EP2', 2, 2000, 'style-ep2');
    const oneNew = mk('ONEnew', 0, 3000, 'style-oneoff-new'), oneOld = mk('ONEold', 0, 500, 'style-oneoff-old');
    for (const w of [ep1, ep2, oneNew, oneOld]) await store.works.put(w);
    el('btnLibrary').click();
    const group = () => [...document.querySelectorAll<HTMLElement>('#modal .series-group')].find((g) => g.querySelector('h3')!.textContent!.includes(S));
    await until(() => !!group());
    expect(group()!.querySelector<HTMLElement>('[data-a="next"]')!.dataset.id).toBe(ep2.id);
    group()!.querySelector<HTMLButtonElement>('[data-a="next"]')!.click();
    await until(() => cur().series === S && cur().episode === 3 && el('modal').hidden);
    expect(cur().style.prompt).toBe('style-ep2');
    expect((await store.works.get(oneOld.id))!.episode).toBeUndefined();
    expect((await store.works.get(oneNew.id))!.episode).toBeUndefined();
  });

  it('「이 시리즈 다음 회」 on an open one-off does not make it a second 1화', async () => {
    const one = mk('ONE2', 0, 4000, 'style-one2');
    await openFromLibrary(one);
    el('btnNextEpisode').click();
    await until(() => cur().id !== one.id && cur().series === S);
    expect(cur().episode).toBeGreaterThanOrEqual(3);
    expect((await store.works.get(one.id))!.episode).toBeUndefined();
  });
});

declare global { interface Window { __cardnovel?: { work: () => Work } } }
