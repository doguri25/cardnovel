// Picture prompts and the state 연출 정리 keeps: who a scene shows, the story's people and setting, when 연출 정리 is
// due again, and what a change of art style, a scene typed meanwhile and undo leave behind.
// The app tests load the real src/main.ts on the real index.html in jsdom, with the AI calls replaced (as in fix-app.test.ts).
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError } from '../src/ai/providers';
import { canvaPrompt, characterSheetPrompt, directPrompt, imagePrompt, parseCharacters, scenePeople } from '../src/ai/prompts';
import { DEFAULTS, directionSig, newWork, type Work } from '../src/model';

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

/* ================= prompts ================= */
describe('the people a scene shows', () => {
  const withPeople = (characters: string): Work => { const w = newWork(DEFAULTS); w.style.characters = characters; return w; };
  const names = (w: Work, scene: string) => scenePeople(w, scene).people.map((p) => p.name);
  const KIMS = 'Kim Minho: a Korean bus driver in his 40s, grey cap. Kim Jiwoo: his daughter, a girl of ten in a yellow raincoat. Seo-yeon: a Korean woman in her 20s, beige trench coat.';

  it('a Korean name written surname first is found by the given name the scene uses', () => {
    const w = withPeople(KIMS);
    expect(names(w, 'Minho glances at the rear-view mirror of the night bus.')).toEqual(['Kim Minho']);
    w.cards[3].text = '민호는 거울 속 승객을 다시 봤다.';
    w.cards[3].scene = 'Minho glances at the rear-view mirror of the night bus.';
    expect(canvaPrompt(w, 3)).toContain('Kim Minho: a Korean bus driver in his 40s, grey cap.');
  });

  it('a surname two people share points to neither of them', () => {
    const w = withPeople(KIMS);
    expect(names(w, 'Seo-yeon looks at Mr. Kim behind the wheel.')).toEqual(['Seo-yeon']);
    w.cards[4].text = '서연은 운전석의 김 기사를 바라봤다.';
    w.cards[4].scene = 'Seo-yeon looks at Mr. Kim behind the wheel.';
    expect(canvaPrompt(w, 4)).not.toContain('Kim Jiwoo');
  });

  it('an article, a title or an everyday word in a name does not put that person in other scenes', () => {
    const scene = 'Minji sits alone at the bus stop under the streetlight.';
    for (const other of ['The Driver', 'Bus Driver', 'Detective Han', 'Old Man Choi']) {
      const w = withPeople(`Minji: a Korean girl of 17 in a school uniform. ${other}: a Korean man in his 60s, grey cap.`);
      expect(names(w, scene)).toEqual(['Minji']);
      w.cards[3].text = '민지는 가로등 아래 정류장에 혼자 앉아 있었다.';
      w.cards[3].scene = scene;
      expect(canvaPrompt(w, 3)).not.toContain(other);
    }
    // the identifying part of such a name still finds them
    const w = withPeople('Minji: a Korean girl of 17. Detective Han: a Korean man in his 50s, a long coat.');
    expect(names(w, 'Han lights a cigarette under the bridge.')).toEqual(['Detective Han']);
    expect(names(w, 'Minji and Detective Han wait in the rain.')).toEqual(['Minji', 'Detective Han']);
  });
});

describe('a story that is not set in Korea', () => {
  it('is not called a Korean story when 인물·배경 says otherwise or is left empty', () => {
    for (const world of ['유럽인 · 중세 판타지', '']) {
      const w = newWork(DEFAULTS);
      w.style.world = world;
      w.cards[0].title = '성문';
      w.cards[3].text = '기사는 닫힌 성문 앞에서 오래 기다렸다.';
      w.cards[3].scene = '';
      expect(characterSheetPrompt(w)).not.toContain('Korean');
      expect(imagePrompt(w, 3)).not.toContain('Korean');
      expect(canvaPrompt(w, 3)).not.toContain('Korean');
    }
  });
});

describe('when 연출 정리 is due again', () => {
  const story = (): Work => {
    const w = newWork(DEFAULTS);
    w.cards[0].title = '막차';
    w.cards[0].text = '종점에서 내리지 않은 한 사람';
    w.cards.forEach((c, i) => { if (c.kind === 'body') c.text = `${i}번째 장면. 밤 버스는 비어 있었다.`; });
    return w;
  };

  it('a body card\'s 소제목 or a quote card\'s speaker, which it does not read, does not count', () => {
    const w = story();
    const sig = directionSig(w), prompt = directPrompt(w);
    w.cards[7].title = '그날 밤';
    expect(directPrompt(w)).toBe(prompt);
    expect(directionSig(w)).toBe(sig);
    w.cards[8].layout = 'quote';
    w.cards[8].title = '지수';
    expect(directPrompt(w)).toBe(prompt);
    expect(directionSig(w)).toBe(sig);
  });

  it('the cover\'s title and every card\'s words still count', () => {
    const w = story();
    const sig = directionSig(w);
    w.cards[0].title = '첫차';
    expect(directionSig(w)).not.toBe(sig);
    const v = story();
    v.cards[7].text = '전혀 다른 장면이 되었다.';
    expect(directionSig(v)).not.toBe(sig);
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
const row = (i: number) => document.querySelector<HTMLElement>(`.card-row[data-i="${i}"]`)!;
/** Types into a field of card i's row (its words, 소제목, 머리말 or scene), the way the writer does. */
const typeIn = (i: number, f: string, text: string) => {
  const box = row(i).querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-f="${f}"]`)!;
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
};
const ctrlZ = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
const pickStyle = (preset: string) => {
  const sel = el<HTMLSelectElement>('stylePreset');
  sel.value = preset;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
};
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
/** One typing burst is one undo step: wait for the last one to end, so the next typing makes its own step. */
const burstOver = () => sleep(1600);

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

const NIGHT_NOTE = 'People appear only as silhouettes or from behind, no detailed faces.';
const directAnswer = () => ({ characters: 'Minho: a Korean man in his 40s, navy uniform.', scenes: Array.from({ length: 19 }, (_, i) => ({ card: i + 1, scene: `Directed ${i + 1}` })) });

describe('changing the art style', () => {
  it('어두운 밤 미스터리 keeps the looks the writer typed and adds its own note; leaving it takes only that note away', async () => {
    await openFromLibrary(storyWork('N'));
    pickStyle('webtoon');
    const mine = 'Minji: 내가 정한 생김새, 단발, 노란 우비.';
    const chars = el<HTMLTextAreaElement>('styleChars');
    chars.value = mine;
    chars.dispatchEvent(new Event('input', { bubbles: true }));
    pickStyle('night');
    expect(cur().style.characters).toContain(mine);
    expect(cur().style.characters).toContain(NIGHT_NOTE);
    expect(cur().style.charactersByWriter).toBe(true);
    expect(cur().style.directedFor).toBe(directionSig(cur()));
    // the note goes along as a note for everyone, the looks stay Minji's
    expect(parseCharacters(cur().style.characters)).toEqual({ named: [{ name: 'Minji', desc: '내가 정한 생김새, 단발, 노란 우비' }], general: NIGHT_NOTE });
    pickStyle('webtoon');
    expect(cur().style.characters).toBe(mine);
    expect(cur().style.charactersByWriter).toBe(true);
  });

  it('leaving 어두운 밤 미스터리 does not carry its silhouette note into the next style', async () => {
    await openFromLibrary(storyWork('M')); // a new work's style: night, with only its own note
    expect(cur().style.characters).toBe(NIGHT_NOTE);
    pickStyle('watercolor');
    expect(cur().style.characters).not.toContain('silhouettes');
  });
});

describe('a scene typed while the AI writes the scenes that are out of date', () => {
  const stale = (name: string) => {
    const w = storyWork(name);
    w.cards[5].text = '완전히 새로 쓴 글: 민지는 비 오는 정류장에서 노란 우산을 펼치고 막차를 기다렸다.'; // its scene no longer fits
    w.style.directedFor = directionSig(w);
    return w;
  };
  const mine = 'Minji opens a yellow umbrella at the rainy bus stop.';

  it('stays, and the picture is drawn from it', async () => {
    await openFromLibrary(stale('R'));
    const g = gate();
    let asked = 0;
    hooks.generateJSON = async (req) => { if (req.tag !== 'scene') throw new AiError('upstream'); asked++; await g.wait; return { scenes: [{ card: 6, scene: 'AI scene for card 6' }] }; };
    const drawn: string[] = [];
    hooks.drawCard = async (wk, i) => { drawn.push(wk.cards[i].scene); return { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' }; };
    try {
      row(5).querySelector<HTMLButtonElement>('button[data-act="ai"]')!.click();
      await until(() => asked === 1);
      typeIn(5, 'scene', mine);
      g.open();
      await until(() => drawn.length === 1 && !row(5).querySelector('.pic.busy'));
      expect(drawn).toEqual([mine]);
      expect(cur().cards[5].scene).toBe(mine);
      expect(cur().cards[5].sceneByWriter).toBe(true);
      expect(row(5).querySelector<HTMLTextAreaElement>('textarea[data-f="scene"]')!.value).toBe(mine);
    } finally { hooks.generateJSON = null; hooks.drawCard = null; }
  });

  it('stays on the copy of the work opened again meanwhile', async () => {
    const A = await openFromLibrary(stale('R2'));
    const g = gate();
    let asked = 0;
    hooks.generateJSON = async (req) => { if (req.tag !== 'scene') throw new AiError('upstream'); asked++; await g.wait; return { scenes: [{ card: 6, scene: 'AI scene for card 6' }] }; };
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    try {
      row(5).querySelector<HTMLButtonElement>('button[data-act="ai"]')!.click();
      await until(() => asked === 1);
      await openFromLibrary(storyWork('R3')); // another work, then the first one again: a new copy of it
      await sleep(1200);
      await openFromLibrary((await store.works.get(A.id))!);
      typeIn(5, 'scene', mine);
      g.open();
      await until(() => !!cur().cards[5].svg); // the picture comes after the scene is put on the open copy
      expect(cur().id).toBe(A.id);
      expect(cur().cards[5].scene).toBe(mine);
      expect(cur().cards[5].sceneByWriter).toBe(true);
    } finally { hooks.generateJSON = null; hooks.drawCard = null; }
  });
});

describe('undo and 연출 정리', () => {
  it('Ctrl+Z right after 연출 정리 takes back only that, and 연출 정리 is due again', async () => {
    const q = storyWork('Q');
    delete q.style.directedFor; // its scenes were not directed yet
    await openFromLibrary(q);
    await burstOver();
    typeIn(4, 'label', '전환점'); // an undo step before 연출 정리
    hooks.generateJSON = async (req) => { if (req.tag !== 'direct') throw new AiError('empty'); return directAnswer(); };
    try {
      el<HTMLButtonElement>('btnDirect').click();
      await until(() => cur().cards[5].scene === 'Directed 6');
    } finally { hooks.generateJSON = null; }
    ctrlZ();
    const w = cur();
    expect(w.cards[4].label).toBe('전환점');
    expect(w.cards[5].scene).toBe('Scene 6');
    // the old scenes are not taken for directed ones: 모든 그림 그리기 directs again
    expect(w.style.directedFor).not.toBe(directionSig(w));
  });

  it('undoing a scene the writer typed gives the AI\'s scene back as the AI\'s', async () => {
    await openFromLibrary(storyWork('Q2'));
    await burstOver();
    typeIn(6, 'scene', 'Minsu with a red umbrella.');
    expect(cur().cards[6].sceneByWriter).toBe(true);
    ctrlZ();
    expect(cur().cards[6].scene).toBe('Scene 7');
    expect(cur().cards[6].sceneByWriter).toBeFalsy();
    expect(directPrompt(cur())).not.toContain('작가가 정한 장면(그대로 둡니다)');
  });

  it('a step from before the scene was written again puts back the words it was written for', async () => {
    const w = storyWork('Q3');
    w.cards[5].text = '완전히 새로 쓴 글: 민지는 비 오는 정류장에서 노란 우산을 펼치고 막차를 기다렸다.';
    w.style.directedFor = directionSig(w);
    await openFromLibrary(w);
    await burstOver();
    typeIn(3, 'label', '시작'); // an undo step while card 6's scene is out of date
    hooks.generateJSON = async (req) => { if (req.tag !== 'scene') throw new AiError('upstream'); return { scenes: [{ card: 6, scene: 'AI scene for card 6' }] }; };
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    try {
      row(5).querySelector<HTMLButtonElement>('button[data-act="ai"]')!.click();
      await until(() => cur().cards[5].scene === 'AI scene for card 6' && !row(5).querySelector('.pic.busy'));
    } finally { hooks.generateJSON = null; hooks.drawCard = null; }
    ctrlZ();
    // the old scene is back, and still reads as out of date: it is written again before the next picture
    expect(cur().cards[5].scene).toBe('Scene 6');
    expect(row(5).querySelector('.scene-field em')).toBeTruthy();
  });
});

describe('a 소제목 typed on a directed work', () => {
  it('does not make 모든 그림 그리기 direct again', async () => {
    await openFromLibrary(storyWork('T7'));
    typeIn(7, 'title', '그날 밤');
    const tags: string[] = [];
    hooks.generateJSON = async (req) => { tags.push(req.tag ?? ''); throw new AiError('empty'); };
    hooks.drawCard = async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    try {
      el<HTMLButtonElement>('btnArtAll').click();
      await until(() => !drawing() && cur().cards.filter((c) => c.svg).length === 19, 15000);
      expect(tags).not.toContain('direct');
    } finally { hooks.generateJSON = null; hooks.drawCard = null; }
  });
});
