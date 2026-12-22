import { isHex, type RatioKey, type SavedTheme, type ThemeKey } from './themes';

export const BODY_COUNT = 18;
export const TOTAL_CARDS = BODY_COUNT + 2;

export type CardKind = 'cover' | 'body' | 'outro';
export type OutroKind = 'question' | 'teaser' | 'note' | 'afterglow' | 'none';
/** where a card's picture came from; 'gemini-app': drawn by the writer in the Gemini app and pasted or uploaded */
export type ImgSource = 'gemini' | 'openai' | 'claude' | 'canvaai' | 'canva' | 'upload' | 'gemini-app';
export type ImgPos = 'top' | 'center' | 'bottom';
/** stack: picture on top, words below · full: the picture fills the card, words over it · quote: one line of dialogue, large */
export type CardLayout = 'stack' | 'full' | 'quote';
/** where the words sit inside their zone; auto = the layout's own choice */
export type TextPos = 'auto' | 'top' | 'center' | 'bottom';
export type InputMode = 'auto' | 'long' | 'idea' | 'split';
export type TextProvider = 'anthropic' | 'google' | 'openai';
/** canvaai: Canva's own image AI on the writer's Canva account · canva: draw each card by hand in the Canva editor */
export type ImageProvider = 'gemini' | 'openai' | 'claude' | 'canvaai' | 'canva' | 'upload';

export interface Card {
  id: string;
  kind: CardKind;
  /** small eyebrow line above the text (series name on the cover, beat name on body cards) */
  label: string;
  showLabel: boolean;
  /** cover: the story title; body: optional sub-title */
  title: string;
  /** cover: the hook line; body: the card text; outro: the add-on line */
  text: string;
  /** what the illustration of this card shows (English, written by the text AI) */
  scene: string;
  /** the card's words when its scene was written; when they change a lot the scene is written again before drawing */
  sceneFor?: string;
  /** the writer typed this scene: 연출 정리 keeps it until the card's words change a lot again */
  sceneByWriter?: boolean;
  /** turning point or emotional peak: the title and bar use the theme's accent colour */
  accent: boolean;
  svg?: string;
  img?: string;
  imgSource?: ImgSource;
  imgPos?: ImgPos;
  /** the Canva design this card's picture was made in, to export it again */
  canvaDesignId?: string;
  layout?: CardLayout;
  /** type size multiplier for this card (0.85 – 1.3); the renderer still shrinks text that does not fit */
  textScale?: number;
  textPos?: TextPos;
}

export const TEXT_SCALES: { value: number; name: string }[] = [
  { value: 0.85, name: '작게' }, { value: 1, name: '보통' }, { value: 1.15, name: '크게' }, { value: 1.3, name: '아주 크게' },
];
export const TEXT_POS_NAME: Record<TextPos, string> = { auto: '자동', top: '위', center: '가운데', bottom: '아래' };

/** Words between asterisks (*like this*) are drawn in the theme's accent colour. */
export const stripMarks = (s: string): string => String(s ?? '').replace(/\*([^*\n]+)\*/g, '$1');
export function parseMarks(s: string): { plain: string; flags: boolean[] } {
  let plain = '';
  const flags: boolean[] = [];
  const re = /\*([^*\n]+)\*/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const before = s.slice(last, m.index);
    plain += before + m[1];
    for (let k = 0; k < before.length; k++) flags.push(false); // one flag per UTF-16 unit, like string indices
    for (let k = 0; k < m[1].length; k++) flags.push(true);
    last = m.index + m[0].length;
  }
  const rest = s.slice(last);
  plain += rest;
  for (let k = 0; k < rest.length; k++) flags.push(false);
  return { plain, flags };
}

export type BrandPos = 'tl' | 'tr' | 'bl' | 'br';
export interface Brand {
  kind: 'logo' | 'handle';
  /** data URL of the logo (PNG with transparency works best) */
  logo?: string;
  pos: BrandPos;
  /** width of the logo as a share of the card width, in % (handle text scales with it) */
  size: number;
  opacity: number;
  /** which cards carry it */
  scope: 'all' | 'cover' | 'ends';
}
export const DEFAULT_BRAND: Brand = { kind: 'handle', pos: 'tr', size: 14, opacity: 0.75, scope: 'all' };
export const BRAND_POS_NAME: Record<BrandPos, string> = { tl: '위 왼쪽', tr: '위 오른쪽', bl: '아래 왼쪽', br: '아래 오른쪽' };
export const BRAND_SCOPE_NAME: Record<Brand['scope'], string> = { all: '모든 카드', cover: '표지만', ends: '표지와 마지막 장' };

export const LAYOUT_NAME: Record<CardLayout, string> = { stack: '기본', full: '전면 그림', quote: '대사' };

export interface ArtStyle {
  preset: string;
  name: string;
  description: string;
  /** English art direction sent to the image model */
  prompt: string;
  /** English one-liners describing the main characters, so they look the same on every card */
  characters: string;
  /** who the people are and where it happens (인물·배경), e.g. 한국인 · 현대 한국; empty means not specified */
  world: string;
  /** the writer typed the characters themselves: 연출 정리 keeps them */
  charactersByWriter?: boolean;
  /** textSig of the words the last 연출 정리 was done for */
  directedFor?: string;
  /** character reference picture (data URL) sent with every picture request, so faces and clothes stay the same */
  refImage?: string;
}

export type ReviewAxis = 'hook' | 'flow' | 'consistency' | 'turn' | 'ending';
export const REVIEW_AXES: Record<ReviewAxis, string> = { hook: '첫 장 흡입력', flow: '몰입·리듬', consistency: '개연성', turn: '반전·전환', ending: '결말 여운' };
export interface ReviewNote {
  index: number; verdict: 'good' | 'fix' | 'cut'; issue: string; suggestion: string;
  /** the card the note is about, to find it after cards are moved (reviews saved before this have none) */
  cardId?: string;
}
export interface Review {
  at: number;
  /** card texts the review was written for, to tell when it no longer matches */
  sig: string;
  scores: Record<ReviewAxis, number>;
  summary: string;
  strengths: string[];
  notes: ReviewNote[];
  titles: { title: string; hook: string; why: string }[];
  /** how many past works' post numbers the review was told about */
  history?: number;
}

export interface Work {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  ratio: RatioKey;
  /** a built-in theme, or 'custom' for the writer's own theme kept in customTheme */
  theme: ThemeKey | 'custom';
  customTheme?: SavedTheme;
  /** logo or handle watermark (a copy of the brand settings, so the work renders the same anywhere) */
  brand?: Brand;
  font: string;
  series: string;
  handle: string;
  follow: string;
  outroKind: OutroKind;
  cards: Card[];
  caption: string;
  hashtags: string[];
  style: ArtStyle;
  source: { mode: InputMode; text: string };
  textAI: { provider: TextProvider; model: string };
  imageAI: { provider: ImageProvider; model: string };
  thumb?: string;
  /** episode number inside the series (1, 2, …); empty for a one-off story */
  episode?: number;
  /** a few sentences on what happens, written by the text AI, given to the next episode */
  summary?: string;
  review?: Review;
  /** the 20 cards as finished in Canva; when `on`, every output uses these pictures instead of drawing the cards */
  finished?: { designId: string; editUrl?: string; images: string[]; at: number; on: boolean };
  /** a copy of the series bible, so backups and exported files carry it */
  seriesBible?: import('./bible').SeriesBible;
  /** where and when this episode was posted, and how it did (numbers typed in by the writer) */
  posts?: PostRecord[];
}

export type PostKind = 'feed' | 'reels' | 'other';
export const POST_KIND_NAME: Record<PostKind, string> = { feed: '인스타 게시물', reels: '인스타 릴스', other: '다른 곳' };
export type PostMetric = 'reach' | 'likes' | 'comments' | 'saves' | 'shares' | 'follows';
export const POST_METRICS: Record<PostMetric, string> = { reach: '도달·조회', likes: '좋아요', comments: '댓글', saves: '저장', shares: '공유', follows: '팔로우' };
export interface PostRecord {
  id: string;
  /** when it was posted */
  at: number;
  kind: PostKind;
  url: string;
  /** null: not entered */
  reach: number | null; likes: number | null; comments: number | null; saves: number | null; shares: number | null; follows: number | null;
  note: string;
  /** when the numbers were last updated */
  updatedAt: number;
  /** the hashtags the work had when the post was logged, to see which ones do well */
  tags?: string[];
}
export const newPost = (at = Date.now(), tags: string[] = []): PostRecord => ({
  id: newId(), at, kind: 'feed', url: '', reach: null, likes: null, comments: null, saves: null, shares: null, follows: null, note: '', updatedAt: at,
  ...(tags.length ? { tags: [...tags] } : {}),
});

export const OUTRO_KINDS: Record<OutroKind, { name: string; ask: string }> = {
  question: { name: '독자 질문', ask: '독자에게 던지는 질문 한 줄. 댓글로 생각을 남기고 싶어지게. 결말을 밝히지 않음' },
  teaser: { name: '다음 화 예고', ask: '다음 이야기를 궁금하게 만드는 예고 한 줄' },
  note: { name: '작가 한마디', ask: '작가가 독자에게 건네는 짧고 담백한 한마디' },
  afterglow: { name: '여운 한 줄', ask: '이야기의 여운을 남기는 문장 한 줄' },
  none: { name: '없음', ask: '' },
};

/** The looks to pick from; the people and setting (world) are the work's own, added by presetStyle. */
export const STYLE_PRESETS: Omit<ArtStyle, 'world'>[] = [
  {
    preset: 'night', name: '어두운 밤 미스터리', description: '남색·먹색 밤, 창문 불빛 한두 곳, 실루엣과 안개',
    prompt: 'Moody night-time mystery illustration. Deep navy and ink-black palette, warm light only from one or two windows or lamps, cool blue highlights, silhouettes and backlight, soft fog, rain streaks and wet reflections, dark vignette.',
    characters: 'People appear only as silhouettes or from behind, no detailed faces.',
  },
  {
    preset: 'watercolor', name: '수채 동화', description: '부드러운 수채 번짐과 따뜻한 빛의 그림책',
    prompt: 'Soft watercolor storybook illustration with visible paper texture, gentle pastel washes, loose ink outlines and warm, cozy light.',
    characters: '',
  },
  {
    preset: 'webtoon', name: '웹툰', description: '선명한 선과 셀 채색의 한국 웹툰 화풍',
    prompt: 'Clean Korean webtoon-style digital illustration, crisp line art, cel shading, expressive characters, vivid but balanced colors.',
    characters: '',
  },
  {
    preset: 'photo', name: '사진풍', description: '영화 스틸 같은 실사 느낌',
    prompt: 'Cinematic photorealistic still, 35mm film look, natural light, shallow depth of field, muted color grade.',
    characters: '',
  },
  {
    preset: 'pencil', name: '연필 스케치', description: '흑연 스케치에 색 하나만 얹은 그림',
    prompt: 'Graphite pencil sketch with light cross-hatching and a single muted accent color, sketchbook paper texture.',
    characters: '',
  },
  {
    preset: 'flat', name: '평면 일러스트', description: '단순한 도형과 적은 색의 잡지 삽화',
    prompt: 'Flat editorial illustration with simple shapes, a limited palette of four or five colors and subtle grain.',
    characters: '',
  },
];
/** People and setting for a new work: picture AIs otherwise draw Western people for a Korean story. */
export const DEFAULT_WORLD = '한국인 · 현대 한국';
// charactersByWriter false: a new style's looks are the AI's to write (a work saved before the flag existed has none: see applyDirection)
export const presetStyle = (key: string): ArtStyle => ({ ...(STYLE_PRESETS.find((s) => s.preset === key) ?? STYLE_PRESETS[0]), world: DEFAULT_WORLD, charactersByWriter: false });

export const DEFAULTS = {
  series: '3분 미스터리',
  handle: '@midnight.cards',
  follow: '팔로우하고 다음 이야기도 만나 보세요',
};

export const newId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function blankCard(kind: CardKind, i = 0): Card {
  return {
    id: newId() + i,
    kind,
    label: '',
    showLabel: kind !== 'body',
    title: '',
    text: '',
    scene: '',
    accent: false,
  };
}

export interface WorkDefaults {
  series: string;
  handle: string;
  follow: string;
  theme?: ThemeKey | 'custom';
  customTheme?: SavedTheme;
  ratio?: RatioKey;
  font?: string;
  textAI?: Work['textAI'];
  imageAI?: Work['imageAI'];
}

export function newWork(d: WorkDefaults): Work {
  const cards: Card[] = [blankCard('cover')];
  for (let i = 0; i < BODY_COUNT; i++) cards.push(blankCard('body', i + 1));
  cards.push(blankCard('outro', TOTAL_CARDS));
  const now = Date.now();
  return {
    id: newId(),
    name: '',
    createdAt: now,
    updatedAt: now,
    ratio: d.ratio ?? '1:1',
    theme: d.theme === 'custom' && !d.customTheme ? 'fog' : d.theme ?? 'fog',
    ...(d.theme === 'custom' && d.customTheme ? { customTheme: { ...d.customTheme } } : {}),
    font: d.font ?? 'auto',
    series: d.series,
    handle: d.handle,
    follow: d.follow,
    outroKind: 'question',
    cards,
    caption: '',
    hashtags: [],
    style: presetStyle('night'),
    source: { mode: 'auto', text: '' },
    textAI: d.textAI ?? { provider: 'anthropic', model: '' },
    imageAI: d.imageAI ?? { provider: 'gemini', model: '' },
  };
}

/** A review read from storage or a file: only numbers, known words and strings, so none of it can turn into markup. */
function cleanReview(raw: unknown): Review | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const num = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  const scores = Object.fromEntries((Object.keys(REVIEW_AXES) as ReviewAxis[]).map((a) => [a, Math.max(0, Math.min(20, Math.round(num(obj(r.scores)[a]))))])) as Record<ReviewAxis, number>;
  const notes: ReviewNote[] = [];
  for (const x of list(r.notes)) {
    const n = obj(x);
    const index = Number(n.index);
    if (!Number.isInteger(index) || index < 0 || index >= TOTAL_CARDS - 1) continue;
    notes.push({ index, verdict: n.verdict === 'cut' ? 'cut' : 'fix', issue: str(n.issue), suggestion: str(n.suggestion), ...(typeof n.cardId === 'string' && n.cardId ? { cardId: n.cardId } : {}) });
  }
  const history = Math.round(num(r.history));
  return {
    at: num(r.at),
    sig: str(r.sig),
    scores,
    summary: str(r.summary),
    strengths: list(r.strengths).filter((s): s is string => typeof s === 'string'),
    notes,
    titles: list(r.titles).map((x) => { const t = obj(x); return { title: str(t.title), hook: str(t.hook), why: str(t.why) }; }).filter((t) => t.title),
    ...(history > 0 ? { history } : {}),
  };
}

/** A picture kept in a work: an image data URL, with nothing in it that could end the HTML attribute it is shown in. */
const isImageData = (s: unknown): s is string => typeof s === 'string' && /^data:image\/[\w.+-]+[;,][^"<>]*$/i.test(s);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = <K extends string>(v: unknown, names: Record<K, string>, fallback: K): K => (typeof v === 'string' && Object.hasOwn(names, v) ? v as K : fallback);

function cleanBrand(raw: unknown): Brand | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const b = raw as Record<string, unknown>;
  return {
    kind: b.kind === 'logo' ? 'logo' : 'handle',
    ...(isImageData(b.logo) ? { logo: b.logo } : {}),
    pos: oneOf(b.pos, BRAND_POS_NAME, DEFAULT_BRAND.pos),
    size: isNum(b.size) ? b.size : DEFAULT_BRAND.size,
    opacity: isNum(b.opacity) ? b.opacity : DEFAULT_BRAND.opacity,
    scope: oneOf(b.scope, BRAND_SCOPE_NAME, DEFAULT_BRAND.scope),
  };
}

/** One logged post as the writer could have typed it (none when it is not a post at all). */
function cleanPost(raw: unknown): PostRecord[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const p = raw as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const metric = (v: unknown): number | null => (isNum(v) && v >= 0 ? v : null);
  const at = isNum(p.at) ? p.at : isNum(p.updatedAt) ? p.updatedAt : 0;
  return [{
    id: typeof p.id === 'string' && p.id ? p.id : newId(),
    at,
    kind: oneOf(p.kind, POST_KIND_NAME, 'feed'),
    url: str(p.url),
    reach: metric(p.reach), likes: metric(p.likes), comments: metric(p.comments), saves: metric(p.saves), shares: metric(p.shares), follows: metric(p.follows),
    note: str(p.note),
    updatedAt: isNum(p.updatedAt) ? p.updatedAt : at,
    ...(Array.isArray(p.tags) ? { tags: p.tags.filter((t): t is string => typeof t === 'string') } : {}),
  }];
}

/** Keeps a work loaded from storage or a file in the shape the app expects (20 cards: cover, 18 body, outro). */
export function normalizeWork(w: Omit<Partial<Work>, 'cards'> & { cards?: Partial<Card>[] }, d: WorkDefaults): Work {
  const base = newWork(d);
  const out: Work = { ...base, ...w, cards: base.cards } as Work;
  const src = Array.isArray(w.cards) ? w.cards : [];
  const cover = src.find((c) => c.kind === 'cover');
  const outro = src.find((c) => c.kind === 'outro');
  const body = src.filter((c) => c.kind === 'body');
  const fill = (c: Partial<Card> | undefined, kind: CardKind, i: number): Card => ({ ...blankCard(kind, i), ...(c ?? {}), kind });
  out.cards = [fill(cover, 'cover', 0)];
  for (let i = 0; i < BODY_COUNT; i++) out.cards.push(fill(body[i], 'body', i + 1));
  out.cards.push(fill(outro, 'outro', TOTAL_CARDS));
  if (!out.style || typeof out.style !== 'object') out.style = presetStyle('night');
  // works saved before 인물·배경 existed: Korean, like a new work (a field the writer cleared stays empty)
  if (typeof out.style.world !== 'string') out.style = { ...out.style, world: DEFAULT_WORLD };
  // directed by 0.3.5, whose signature also read 소제목 and speakers: the same words, so not a paid 연출 정리 again
  if (out.style.directedFor && out.style.directedFor === oldDirectionSig(out)) out.style = { ...out.style, directedFor: directionSig(out) };
  if (!Array.isArray(out.hashtags)) out.hashtags = [];
  if (!out.source) out.source = { mode: 'auto', text: '' };
  // a file, Drive or an old version may carry anything, and these go into the page as markup:
  // pictures must be image data URLs, colours #rrggbb, the episode a number
  for (const c of out.cards) {
    if (c.img !== undefined && !isImageData(c.img)) delete c.img;
    if (c.svg !== undefined && typeof c.svg !== 'string') delete c.svg;
  }
  if (out.thumb !== undefined && !isImageData(out.thumb)) delete out.thumb;
  if (out.style.refImage !== undefined && !isImageData(out.style.refImage)) { out.style = { ...out.style }; delete out.style.refImage; }
  // the watermark and the posting log fill the fields of their dialogs: numbers must be numbers, choices one of the choices
  if (out.brand !== undefined) { const b = cleanBrand(out.brand); if (b) out.brand = b; else delete out.brand; }
  if (out.posts !== undefined) { if (Array.isArray(out.posts)) out.posts = out.posts.flatMap(cleanPost); else delete out.posts; }
  if (out.finished && !(Array.isArray(out.finished.images) && out.finished.images.every(isImageData))) delete out.finished;
  const t = out.customTheme;
  if (t && !(Array.isArray(t.bg) && t.bg.length === 2 && [...t.bg, t.text, t.accent].every((x) => typeof x === 'string' && isHex(x)))) {
    delete out.customTheme;
    if (out.theme === 'custom') out.theme = 'fog';
  }
  if (out.episode !== undefined && !(Number.isInteger(out.episode) && out.episode >= 1)) delete out.episode;
  const review = cleanReview(w.review);
  if (review) {
    // a review from before notes kept their card: while the cards are as reviewed, each note's place says which card it is
    if (review.sig === textSig(out)) for (const n of review.notes) n.cardId ??= out.cards[n.index].id;
    out.review = review;
  } else delete out.review;
  return out;
}

export const workTitle = (w: Work): string => stripMarks(w.cards[0]?.title || '').trim() || '제목 없음';
/** "3분 미스터리 · 2화" — the series line on the cover and the last card */
export const seriesLine = (w: Pick<Work, 'series' | 'episode'>): string => [w.series, w.episode ? `${w.episode}화` : ''].filter(Boolean).join(' · ');
/** a short fingerprint of the cards' words, to see whether a review still matches them */
const cardsSig = (cards: Card[]): string => {
  let h = 2166136261;
  for (const ch of cards.map((c) => `${c.title}|${c.text}`).join('\n')) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
};
export const textSig = (w: Work): string => cardsSig(w.cards);
/** The words 연출 정리 reads (every card but the last; of a body card only its words, not its 소제목 or speaker):
 *  it is due again only when these change. */
export const directionSig = (w: Work): string => cardsSig(w.cards.filter((c) => c.kind !== 'outro').map((c) => (c.kind === 'cover' ? c : { ...c, title: '' })));
/** directionSig as 0.3.5 wrote it (every card's 소제목 included), for works directed then. */
const oldDirectionSig = (w: Work): string => cardsSig(w.cards.filter((c) => c.kind !== 'outro'));
export const countChars = (s: string): number => stripMarks(s || '').replace(/\s/g, '').length;
