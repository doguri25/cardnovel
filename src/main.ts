import './styles.css';
import { aiMessage, AiError, listModels, onUsage, pickDefault, type ModelInfo, type ModelLists } from './ai/providers';
import { applyDirection, askDirection, compose, drawCard, drawCharacterSheet, refreshScenes, rewriteCard, sceneStale, summarize, writeOutro, dataUrlParts, shrinkImage, type CardRefs, type ImageAI, type SeriesContext, type TextAI } from './ai/compose';
import { asPrev, groupBySeries, nextEpisodeNumber, nextEpisodeWork, previousEpisodes, seriesName } from './series';
import { adoptBible, bibleText, loadBible } from './bible';
import {
  BODY_COUNT, LAYOUT_NAME, OUTRO_KINDS, TEXT_POS_NAME, TEXT_SCALES, STYLE_PRESETS, TOTAL_CARDS, countChars, directionSig, newWork, normalizeWork, presetStyle, seriesLine, stripMarks, textSig, workTitle,
  type Card, type CardLayout, type ImageProvider, type ImgSource, type TextPos, type InputMode, type OutroKind, type TextProvider, type Work, type WorkDefaults,
} from './model';
import { detectMode, SAMPLE_SPLIT, splitManuscript } from './parse';
import { artHeight, cardHeight, cardSig, ensureFonts, layoutOf, lookSig, renderCard, srcOf, W } from './render';
import { DEFAULT_SETTINGS, keyFor, loadSettings, maskKey, saveSettings, type Settings } from './settings';
import { kv, works } from './store';
import { FOLDER_NAME } from './drive';
import { daysLeft, dropFromTrash, filterWorks, LIB_SORT_NAME, listTrash, moveToTrash, purgeTrash, takeFromTrash, TRASH_DAYS, type LibSort } from './library';
import { FONT_CHOICES, THEMES, ratioOf, type RatioKey, type ThemeKey } from './themes';
import { captionText, cardFileName, download, fileBase, renderAll as renderAllFiles, renderToBlob, shareCards, zipAll, type ImgFormat } from './export';
import { $, confirmBox, dismissModal, esc, fmtDate, fmtTime, openModal, promptBox, setStatus, toast } from './ui/dom';
import type { App } from './app';
import { renderReview, wireReview } from './ui/review';
import { renderProof, wireProof } from './ui/proof';
import { openInstaPreview } from './ui/insta';
import { openCandidates, variantsFor } from './ui/cover';
import { geminiHelperOpen, openGeminiHelper, type GeminiDeps } from './ui/geminiapp';
import { pastedImage, pasteTarget } from './geminiapp';
import { openBible } from './ui/bible';
import { pullFinished, renderFinishBox, wireFinishBox, type FinishDeps } from './ui/finish';
import { openVersions, type VersionDeps } from './ui/versions';
import { paintMini, wireMobile } from './ui/mobile';
import { currentTab, isPhone, onTabChange, restoreTabs, setTab, wireSteps, type Tab } from './ui/steps';
import { openPalette, type Command } from './ui/palette';
import { okToPost, renderPrecheck } from './ui/precheck';
import { openCaption } from './ui/caption';
import { isStaleChunkError, newVersionReady, watchForUpdates } from './ui/update';
import { deleteAllVersions, saveVersion, versionsAvailable, type VersionReason } from './versions';
import { brandHint, openBrandEditor, openThemeEditor, setBrandOn } from './ui/look';
import { monthTotal, onUsageEvent, openUsage, renderUsagePill } from './ui/usage';
import { money } from './usage';
import { makeShareLink, openShareList, type ShareDeps } from './ui/share';
import { shareStatus } from './share';
import { afterLocalSave, renderDriveBox, startDriveSync, workOpened, type DriveDeps } from './ui/drive';
import { CANVA_MESSAGES, CANVA_STOP, CanvaError, canvaLogin, canvaLogout, canvaMessage, canvaState, canvaStatus, canvaUsage, CANVA_USAGE_HELP, createDesign, exportDesign, parseCanvaState, pictureForCanva, pictureMessage, readLanding } from './canva';

declare const __BUILD__: string;
const BUILD = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev';

/** Google OAuth client ID baked into the build (Vercel env VITE_GOOGLE_CLIENT_ID); the settings field overrides it. */
const DEFAULT_GOOGLE_CLIENT_ID: string = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) || '';

/* ================= state ================= */
let settings: Settings = DEFAULT_SETTINGS;
let work: Work;
let current = 0;
const modelLists: Partial<Record<TextProvider, ModelLists>> = {};
const artBusy = new Set<string>();
let composeCtl: AbortController | null = null;
let artCtl: AbortController | null = null;
let uploadTarget: number | null = null;

const PROVIDER_NAME: Record<TextProvider, string> = { anthropic: 'Claude', google: 'Gemini', openai: 'GPT' };
const IMG_NAME: Record<ImgSource, string> = { gemini: 'Gemini', openai: 'GPT', claude: 'Claude SVG', canvaai: 'Canva AI', canva: 'Canva', upload: '올림', 'gemini-app': 'Gemini 앱' };
/** the Canva connection is used to draw (Canva AI) or to edit by hand (Canva) */
const usesCanva = (p: ImageProvider) => p === 'canva' || p === 'canvaai';
const KIND_NAME: Record<Card['kind'], string> = { cover: '표지', body: '본문', outro: '마지막' };

const defaults = (): WorkDefaults => ({
  series: settings.series, handle: settings.handle, follow: settings.follow,
  textAI: { ...settings.textAI }, imageAI: { ...settings.imageAI },
});

/* ================= what feature modules may use ================= */
const app: App = {
  work: () => work,
  openWork: (w) => openWork(w),
  save: () => save(),
  flush: async () => { clearTimeout(persistTimer); dirty = true; await persist(true); },
  pushUndo: () => pushUndo(),
  refreshRow: (i) => refreshRow(i),
  select: (i) => select(i),
  scheduleRender: () => scheduleRender(),
  textAI: () => textAI(),
  imageAI: () => imageAI(),
  openSettings: (pane) => openSettings(pane),
  online: () => online(),
  current: () => current,
  settings: () => settings,
  saveSettings: () => saveSettings(settings),
  renderLook: () => renderLook(),
  keepVersion: (reason) => keepVersion(reason),
  goCard: (i, focus) => goCard(i, focus),
  showCard: (i) => showCard(i),
  undo: () => undo(),
  undoToast: (msg) => undoToast(msg),
  openCaption: () => openCaptionHelper(),
};
const shareDeps: ShareDeps = { key: () => settings.shareKey };
const finishDeps: FinishDeps = {
  login: () => goCanvaLogin(), refreshAll: () => { buildCardList(); scheduleRender(); },
  pulled: (w) => { if (w.finished) broadcast({ type: 'canva-finished', workId: w.id, finished: w.finished }); },
};
const driveDeps: DriveDeps = { clientId: () => settings.googleClientId || DEFAULT_GOOGLE_CLIENT_ID, defaults: () => defaults(), reopenLibrary: () => void openLibrary() };
let reviewTimer = 0;
const scheduleReview = () => { clearTimeout(reviewTimer); reviewTimer = window.setTimeout(() => { renderReview(app); renderProof(app); }, 700); };
/** the step tabs' little status lines and the pre-publish check follow every change, a moment later */
let checksTimer = 0;
const scheduleChecks = () => { clearTimeout(checksTimer); checksTimer = window.setTimeout(() => { renderStepStatus(); renderPrecheck(app); }, 500); };
function renderStepStatus() {
  const body = work.cards.filter((c) => c.kind === 'body');
  const filled = body.filter((c) => c.text.trim()).length;
  const pics = work.cards.filter((c) => c.kind !== 'outro' && (c.img || c.svg)).length;
  $('stStory').textContent = filled ? '구성함' : work.source.text.trim() ? '입력함' : '';
  $('stCards').textContent = filled ? `글 ${filled}/${BODY_COUNT} · 그림 ${pics}/${BODY_COUNT + 1}` : '';
  const r = work.review;
  $('stReview').textContent = r ? `${Object.values(r.scores).reduce((a, b) => a + b, 0)}점${r.sig !== textSig(work) ? ' (이전 글)' : ''}` : filled ? '평가 전' : '';
}

/* ================= undo (text and order, last 20 steps) ================= */
// a scene goes back with the words it was written for and whose it was; directedFor tells a step from before a 연출 정리
// `looks`: only on the step a 연출 정리 pushes, which may rewrite them (other steps leave looks typed since alone)
interface Snap { order: string[]; fields: Record<string, Pick<Card, 'label' | 'showLabel' | 'title' | 'text' | 'scene' | 'sceneFor' | 'sceneByWriter' | 'accent'>>; outroKind: OutroKind; caption: string; hashtags: string[]; directedFor?: string; looks?: Pick<Work['style'], 'characters' | 'charactersByWriter'> }
const undoStack: Snap[] = [];
function snapshot(looks = false): Snap {
  const fields: Snap['fields'] = {};
  work.cards.forEach((c) => { fields[c.id] = { label: c.label, showLabel: c.showLabel, title: c.title, text: c.text, scene: c.scene, sceneFor: c.sceneFor, sceneByWriter: c.sceneByWriter, accent: c.accent }; });
  const s: Snap = { order: work.cards.map((c) => c.id), fields, outroKind: work.outroKind, caption: work.caption, hashtags: [...work.hashtags], directedFor: work.style.directedFor };
  if (looks) s.looks = { characters: work.style.characters, charactersByWriter: work.style.charactersByWriter };
  return s;
}
function pushUndo(looks = false) {
  undoStack.push(snapshot(looks));
  if (undoStack.length > 20) undoStack.shift();
  $<HTMLButtonElement>('btnUndo').disabled = false;
}
let typingBurst = 0;
function pushUndoTyping() {
  // one undo step per burst of typing
  if (!typingBurst) pushUndo();
  clearTimeout(typingBurst);
  typingBurst = window.setTimeout(() => { typingBurst = 0; }, 1500);
}
function undo() {
  const s = undoStack.pop();
  $<HTMLButtonElement>('btnUndo').disabled = !undoStack.length;
  if (!s) return;
  const byId = new Map(work.cards.map((c) => [c.id, c]));
  // a step kept for another work's cards would empty this one: such steps are not this work's to undo
  if (s.order.length !== work.cards.length || s.order.some((id) => !byId.has(id))) {
    undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true;
    toast('되돌릴 기록이 없어요.');
    return;
  }
  work.cards = s.order.map((id) => byId.get(id)).filter((c): c is Card => !!c);
  work.cards.forEach((c) => Object.assign(c, s.fields[c.id]));
  // the scenes from before a 연출 정리 are back: it is due again
  if (s.directedFor !== work.style.directedFor) delete work.style.directedFor;
  // and so are the people's looks it replaced (and whose they were: the writer's, the AI's, or from before the flag)
  if (s.looks) {
    work.style.characters = s.looks.characters;
    if (s.looks.charactersByWriter === undefined) delete work.style.charactersByWriter;
    else work.style.charactersByWriter = s.looks.charactersByWriter;
  }
  work.outroKind = s.outroKind;
  work.caption = s.caption;
  work.hashtags = [...s.hashtags];
  save(); renderAllUI();
  toast('되돌렸어요.');
}

/** A notice with 「되돌리기」 for the change just made; it only undoes that change, not a later one. */
function undoToast(msg: string) {
  // the step the change pushed (with 20 steps kept, a later step leaves the count the same: compare the step itself)
  const top = undoStack[undoStack.length - 1];
  toast(msg, 6500, { label: '되돌리기', run: () => {
    if (top && undoStack[undoStack.length - 1] === top) undo();
    else toast('그 뒤에 다른 변경이 있어요. 카드 편집의 「되돌리기」를 써 주세요.');
  } });
}

/* ================= versions ================= */
const TIMED_VERSION_MS = 10 * 60_000;
let lastTimedVersion = Date.now();
/** Keeps a version of the open work (never blocks or fails the action that asked for it). */
async function keepVersion(reason: VersionReason, w: Work = work): Promise<void> {
  if (!versionsAvailable()) return;
  try { await saveVersion(w, reason); } catch { /* history is a convenience */ }
}
const versionDeps: VersionDeps = {
  restore: async (v) => {
    const keep = { id: work.id, createdAt: work.createdAt };
    work = normalizeWork({ ...v, ...keep, updatedAt: Date.now() }, defaults());
    undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true;
    save(); renderAllUI();
  },
  openCopy: async (v) => {
    await keepVersion('leave');
    const { posts: _posts, ...rest } = v; // the posts stay with the work that was posted, as with a library copy
    const copy = normalizeWork({ ...rest, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: `${workTitle(v)} · ${fmtDate(Date.now())} 버전 사본`, createdAt: Date.now(), updatedAt: Date.now() }, defaults());
    await works.put(copy);
    await openWork(copy, false);
  },
};

/* ================= saving ================= */
let persistTimer = 0, dirty = false, thumbSig = '';
/** Rough size of the pictures kept in the work: a big work is written less often while typing. */
const pictureBytes = (w: Work): number => w.cards.reduce((n, c) => n + (c.img?.length ?? 0) + (c.svg?.length ?? 0), 0)
  + (w.finished?.images.reduce((n, x) => n + x.length, 0) ?? 0) + (w.style.refImage?.length ?? 0);
function save() {
  scheduleChecks();
  // always forward, even when the copy came from a device whose clock runs ahead: an edit here must read as newer
  work.updatedAt = Math.max(Date.now(), (work.updatedAt || 0) + 1);
  dirty = true;
  $('savedAt').textContent = '저장 중…';
  clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => void persist(true), pictureBytes(work) > 3_000_000 ? 1800 : 800);
}
/** The saves under way, so a change to a work no longer open can wait for its last save. */
let writing: Promise<unknown> = Promise.resolve();
async function persist(withThumb: boolean) {
  if (!dirty) return;
  dirty = false;
  const done = writeWork(withThumb);
  writing = Promise.all([writing, done]);
  await done;
}
async function writeWork(withThumb: boolean) {
  // the work being written: another work may be opened before this one is in the store
  const w = work;
  try {
    // the library thumbnail is the cover: redraw it only when the cover changed
    const sig = cardSig(w, 0);
    if (withThumb && (sig !== thumbSig || !w.thumb)) { try { w.thumb = await makeThumb(w); thumbSig = sig; } catch { /* keep the old one */ } }
    await works.put(w);
    if (work !== w) return;
    await kv.set('currentId', w.id);
    $('savedAt').textContent = `자동 저장됨 · ${fmtTime(Date.now())}`;
    afterLocalSave(app);
    if (Date.now() - lastTimedVersion > TIMED_VERSION_MS) { lastTimedVersion = Date.now(); void keepVersion('timer'); }
  } catch {
    if (work === w) dirty = true;
    $('savedAt').textContent = '자동 저장 실패 — 보관함 「내보내기」로 백업해 두세요';
  }
}
async function makeThumb(w: Work): Promise<string> {
  const c = document.createElement('canvas');
  c.width = W; c.height = cardHeight(w);
  await renderCard(c.getContext('2d')!, w, 0);
  const t = document.createElement('canvas');
  t.width = t.height = 180;
  t.getContext('2d')!.drawImage(c, 0, 0, W, W, 0, 0, 180, 180);
  return t.toDataURL('image/jpeg', 0.72);
}
/** Replaces the open work with another one. What is still unsaved of the one open now is written first:
 *  an AI result may have come in for it after the caller saved it, and the next autosave would write the new work instead. */
async function switchTo(next: Work): Promise<void> {
  for (let k = 0; dirty && k < 3; k++) { clearTimeout(persistTimer); await persist(true); }
  work = next;
  workOpened(next.id);
}
window.addEventListener('beforeunload', () => { if (dirty) { clearTimeout(persistTimer); void persist(false); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && dirty) { clearTimeout(persistTimer); void persist(false); } });

/* ================= AI choices ================= */
function textAI(): TextAI | null {
  const p = work.textAI.provider;
  const key = keyFor(settings, p);
  if (!key) return null;
  return { provider: p, key, model: work.textAI.model || settings.models[p] };
}
function imageAI(): ImageAI | null {
  const p = work.imageAI.provider;
  if (p === 'canva' || p === 'upload') return null;
  if (p === 'canvaai') return { provider: 'canvaai', key: '', model: 'canva' }; // the Canva connection is the key
  const key = keyFor(settings, p);
  if (!key) return null;
  const model = work.imageAI.model || (p === 'gemini' ? settings.models.geminiImage : p === 'openai' ? settings.models.openaiImage : settings.models.anthropic);
  return { provider: p, key, model, quick: settings.claudeArtTier !== 'detailed' };
}
const online = () => navigator.onLine !== false;

async function loadModels(p: TextProvider, force = false): Promise<ModelLists | null> {
  const key = keyFor(settings, p);
  if (!key) return null;
  if (modelLists[p] && !force) return modelLists[p]!;
  const cached = await kv.get<ModelLists | null>('models.' + p, null);
  if (cached && !force) modelLists[p] = cached;
  if (online()) {
    try {
      const fresh = await listModels(p, key);
      modelLists[p] = fresh;
      await kv.set('models.' + p, fresh);
    } catch (e) {
      if (e instanceof AiError && e.code === 'invalid_key') toast(`${PROVIDER_NAME[p]} ${aiMessage(e)}`);
    }
  }
  return modelLists[p] ?? null;
}

function fillSelect(sel: HTMLSelectElement, list: ModelInfo[], value: string, empty: string) {
  sel.innerHTML = list.length
    ? list.map((m) => `<option value="${esc(m.id)}" ${m.id === value ? 'selected' : ''}>${esc(m.label)}</option>`).join('')
    : `<option value="">${esc(empty)}</option>`;
  if (value && list.length && !list.some((m) => m.id === value)) {
    sel.insertAdjacentHTML('afterbegin', `<option value="${esc(value)}" selected>${esc(value)}</option>`);
  }
}

async function renderTextAI() {
  const p = work.textAI.provider;
  $<HTMLSelectElement>('textProvider').value = p;
  const sel = $<HTMLSelectElement>('textModel');
  const key = keyFor(settings, p);
  if (!key) { fillSelect(sel, [], '', `${PROVIDER_NAME[p]} 키 필요 — 설정에서 넣기`); return; }
  const lists = await loadModels(p);
  const list = lists?.text ?? [];
  if (!work.textAI.model) work.textAI.model = settings.models[p] || pickDefault(p, list);
  fillSelect(sel, list, work.textAI.model, '모델 목록을 불러오지 못했어요');
}

async function renderImageAI() {
  const p = work.imageAI.provider;
  $<HTMLSelectElement>('imageProvider').value = p;
  const sel = $<HTMLSelectElement>('imageModel');
  sel.hidden = usesCanva(p) || p === 'upload';
  // stays off while 「모든 그림 그리기」 runs, so a second run cannot start beside it
  $<HTMLButtonElement>('btnArtAll').disabled = p === 'canva' || p === 'upload' || !online() || !!artCtl;
  if (usesCanva(p)) { void renderCanvaStatus(); return; }
  if (sel.hidden) { setStatus($('artStatus'), '카드마다 「올리기」로 그림을 넣으세요.'); return; }
  const textP: TextProvider = p === 'gemini' ? 'google' : p === 'openai' ? 'openai' : 'anthropic';
  if (!keyFor(settings, textP)) { fillSelect(sel, [], '', `${PROVIDER_NAME[textP]} 키 필요`); setStatus($('artStatus'), `${IMG_NAME[p]}로 그리려면 설정에서 ${PROVIDER_NAME[textP]} 키를 넣어 주세요.`); return; }
  const lists = await loadModels(textP);
  const list = p === 'claude' ? lists?.text ?? [] : lists?.image ?? [];
  const remembered = p === 'gemini' ? settings.models.geminiImage : p === 'openai' ? settings.models.openaiImage : settings.models.anthropic;
  if (!work.imageAI.model) work.imageAI.model = remembered || pickDefault(p === 'gemini' ? 'geminiImage' : p === 'openai' ? 'openaiImage' : 'anthropic', list);
  fillSelect(sel, list, work.imageAI.model, '그림 모델이 없어요');
  setStatus($('artStatus'), p === 'claude' ? `Claude가 SVG로 그려요 (${settings.claudeArtTier === 'detailed' ? '정밀, 장당 30초 안팎' : '빠름, 장당 몇 초'}).` : '표지를 먼저 그리고, 그 그림체에 맞춰 나머지를 그려요.');
}

/* ================= story panel ================= */
function renderStoryPanel() {
  $<HTMLTextAreaElement>('story').value = work.source.text || '';
  setMode(work.source.mode || 'auto', false);
  const sel = $<HTMLSelectElement>('outroKind');
  sel.innerHTML = (Object.keys(OUTRO_KINDS) as OutroKind[]).map((k) => `<option value="${k}" ${k === work.outroKind ? 'selected' : ''}>${OUTRO_KINDS[k].name}</option>`).join('');
  $('outroFixedHint').textContent = [work.series, work.follow, work.handle].filter(Boolean).join(' · ') || '오른쪽 칸에서 넣어요';
}
function setMode(m: InputMode, persist = true) {
  work.source.mode = m;
  document.querySelectorAll<HTMLButtonElement>('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.v === m));
  updateModeHint();
  if (persist) save();
}
function updateModeHint() {
  const text = $<HTMLTextAreaElement>('story').value;
  const m = work.source.mode;
  const eff = m === 'auto' ? detectMode(text) : m;
  const name = { long: '긴 원고 → 18장으로 압축·각색', idea: '줄거리 → 18장으로 살 붙이기', split: '나눈 원고 → 머리글대로 앉히기' }[eff];
  const n = countChars(text);
  $('modeHint').innerHTML = text.trim() ? `${m === 'auto' ? '자동 판단: ' : ''}<b>${name}</b> · ${n.toLocaleString()}자` : '';
}

/* ================= style ================= */
function renderStyle() {
  const s = work.style;
  $('styleName').innerHTML = `그림체 · ${esc(s.name)}${s.preset === 'ai' ? '<span class="badge-ai">AI 제안</span>' : ''}`;
  $('styleDesc').textContent = s.description || '';
  const sel = $<HTMLSelectElement>('stylePreset');
  sel.innerHTML = `<option value="">그림체 바꾸기…</option>` + STYLE_PRESETS.map((p) => `<option value="${p.preset}">${esc(p.name)}</option>`).join('');
  $<HTMLTextAreaElement>('stylePrompt').value = s.prompt;
  $<HTMLTextAreaElement>('styleChars').value = s.characters;
  $<HTMLInputElement>('styleWorld').value = s.world ?? '';
  renderRefBox();
}

function renderRefBox() {
  const ref = work.style.refImage;
  const p = work.imageAI.provider;
  const busy = artBusy.has('ref');
  $('refPic').className = 'refpic' + (ref ? '' : ' empty') + (busy ? ' busy' : '');
  $('refPic').innerHTML = ref ? `<img alt="인물 기준 그림" src="${esc(ref)}">` : '없음';
  $<HTMLButtonElement>('btnRefAI').disabled = busy || !online();
  $<HTMLButtonElement>('btnRefAI').textContent = ref ? 'AI로 다시' : 'AI로 만들기';
  $<HTMLButtonElement>('btnRefCover').disabled = !work.cards[0].img;
  $<HTMLButtonElement>('btnRefClear').hidden = !ref;
  $('refNote').textContent = p === 'gemini' || p === 'openai'
    ? (ref ? '모든 그림에 함께 보내 얼굴·머리·옷차림을 맞춰요.' : '인물 생김새를 고정하려면 기준 그림을 넣으세요. 모든 그림 요청에 함께 보내요.')
    : p === 'canvaai'
      ? 'Canva AI는 참고 그림을 받지 않아요. 그림체 지시문과 인물 생김새를 장마다 함께 보내 맞춰요. 인물 기준 그림은 Gemini·GPT 이미지에서 쓰여요.'
      : `${IMG_NAME[p]}에는 기준 그림을 보내지 않아요. Gemini·GPT 이미지에서 쓰여요.`;
}

async function makeRefSheet() {
  const ai = imageAI();
  if (!ai || ai.provider === 'claude' || ai.provider === 'canvaai') {
    toast(ai ? '인물 기준 그림은 Gemini 이미지나 GPT 이미지로 만들어요. 그림 AI를 바꿔 주세요.' : `${IMG_NAME[work.imageAI.provider]} 키를 먼저 넣어 주세요.`);
    if (!ai && work.imageAI.provider !== 'canva' && work.imageAI.provider !== 'upload') openSettings();
    return;
  }
  if (work.style.refImage && !(await confirmBox('지금 기준 그림을 새로 바꿀까요? 이미 그린 카드는 그대로예요.', { ok: '다시 만들기' }))) return;
  artBusy.add('ref'); renderRefBox();
  setStatus($('artStatus'), '인물 기준 그림을 그리는 중…', 'busy');
  // the work it is for: another work (or another copy of this one) may be opened while it is drawn
  const w = work;
  try {
    const ref = await drawCharacterSheet(w, ai);
    if (await changeWork(w, (t) => { t.style.refImage = ref; })) setStatus($('artStatus'), '인물 기준 그림을 넣었어요. 이제부터 그리는 카드는 이 생김새를 따라요.');
  } catch (e) {
    if (work.id === w.id) setStatus($('artStatus'), aiMessage(e), 'error');
  } finally {
    artBusy.delete('ref'); renderRefBox();
  }
}

/* ================= cards ================= */
const icons = {
  up: '<svg viewBox="0 0 24 24"><path d="M7.4 15.4 6 14l6-6 6 6-1.4 1.4L12 10.8z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M16.6 8.6 18 10l-6 6-6-6 1.4-1.4 4.6 4.6z"/></svg>',
};

/** cards whose design fields are open (by card id), and whether they are open on every card */
const designOpen = new Set<string>();
let designAll = (() => { try { return localStorage.getItem('cardnovel.designAll') === '1'; } catch { return false; } })();

/** The design choices that differ from the defaults, so a closed card still shows them. */
function designSummary(card: Card): string[] {
  const out: string[] = [];
  const isBody = card.kind === 'body';
  const layout = layoutOf(card);
  if (layout !== 'stack') out.push(LAYOUT_NAME[layout]);
  if (card.textScale && card.textScale !== 1) out.push('글자 ' + (TEXT_SCALES.find((t) => t.value === card.textScale)?.name ?? card.textScale));
  if (card.textPos && card.textPos !== 'auto') out.push('글 ' + TEXT_POS_NAME[card.textPos]);
  if (srcOf(card) && card.imgPos && card.imgPos !== 'center') out.push('자르기 ' + (card.imgPos === 'top' ? '위' : '아래'));
  if (isBody && card.showLabel && card.label.trim()) out.push(`머리말 ‘${card.label.trim()}’`);
  if (isBody && card.accent) out.push('강조');
  if (isBody && card.title.trim()) out.push(layout === 'quote' ? `말한 사람 ‘${card.title.trim()}’` : '소제목');
  if (!isBody && !card.showLabel) out.push('시리즈 줄 숨김');
  return out;
}

function cardRowHTML(card: Card, i: number): string {
  const src = srcOf(card);
  const isBody = card.kind === 'body', isCover = card.kind === 'cover', isOutro = card.kind === 'outro';
  const p = work.imageAI.provider;
  const canAI = p !== 'upload' && p !== 'canva';
  const busy = artBusy.has(card.id);
  const pos = card.imgPos || 'center';
  const layout = layoutOf(card);
  const layouts: CardLayout[] = isBody ? ['stack', 'full', 'quote'] : isCover ? ['stack', 'full'] : [];
  const open = designAll || designOpen.has(card.id);
  const summary = designSummary(card);
  return `
    <div class="num">
      ${isBody ? `<button type="button" data-act="up" aria-label="위로" ${i === 1 ? 'disabled' : ''}>${icons.up}</button>` : ''}
      <span>${String(i + 1).padStart(2, '0')}</span>
      ${isBody ? `<button type="button" data-act="down" aria-label="아래로" ${i === BODY_COUNT ? 'disabled' : ''}>${icons.down}</button>` : ''}
    </div>
    <div class="art">
      <div class="pic ${src ? '' : 'empty'} ${busy ? 'busy' : ''}">${src ? `<img alt="" src="${esc(src)}">` : isOutro ? '그림 없어도 됨' : '그림 없음'}${src && card.imgSource ? `<span class="src">${esc(IMG_NAME[card.imgSource])}</span>` : ''}</div>
      <div class="picbtns">
        ${canAI ? `<button class="btn tiny tonal" type="button" data-act="ai" ${busy || !online() ? 'disabled' : ''}>${src ? '다시' : 'AI 그림'}</button>` : ''}
        ${canAI && !isOutro ? `<button class="btn tiny" type="button" data-act="cands" ${busy || !online() ? 'disabled' : ''}>후보 ${variantsFor(i).length}장</button>` : ''}
        ${p === 'canva' ? `<button class="btn tiny tonal" type="button" data-act="canva" ${busy || !online() ? 'disabled' : ''}>${src ? 'Canva에서 고치기' : 'Canva에서 그리기'}</button>` : ''}
        ${p === 'canva' && card.canvaDesignId ? `<button class="btn tiny" type="button" data-act="canvaImport" ${busy || !online() ? 'disabled' : ''}>Canva에서 가져오기</button>` : ''}
        <button class="btn tiny" type="button" data-act="upload">올리기</button>
        ${src ? '<button class="btn tiny" type="button" data-act="clear">지움</button>' : ''}
      </div>
    </div>
    <div class="body">
      ${isCover ? `<input class="input" data-f="title" placeholder="이야기 제목" aria-label="이야기 제목" value="${esc(card.title)}">` : ''}
      ${isOutro ? `<select class="input" data-f="outroKind" aria-label="덧붙임 종류">${(Object.keys(OUTRO_KINDS) as OutroKind[]).map((k) => `<option value="${k}" ${k === work.outroKind ? 'selected' : ''}>${OUTRO_KINDS[k].name}</option>`).join('')}</select>` : ''}
      ${isOutro && work.outroKind === 'none' ? '' : `<textarea class="input" data-f="text" aria-label="${i + 1}번 카드 글" placeholder="${isCover ? '표지에 들어갈 한 줄 훅' : isOutro ? '덧붙임 한 줄' : '카드 본문 · *별표*로 감싼 말은 강조색'}">${esc(card.text)}</textarea>`}
      ${isOutro ? `<div class="fixed">고정: ${esc([work.follow, work.handle].filter(Boolean).join(' · ') || '꾸미기에서 팔로우 문구와 핸들을 넣으세요')}</div>` : ''}
      <div class="design-box" ${open ? '' : 'hidden'}>
        <div class="design-grid">
          ${layouts.length ? `<label><span>배치</span><select class="input pos" data-f="layout">${layouts.map((l) => `<option value="${l}" ${l === layout ? 'selected' : ''}>${LAYOUT_NAME[l]}</option>`).join('')}</select></label>` : ''}
          <label><span>글자 크기</span><select class="input pos" data-f="textScale">${TEXT_SCALES.map((t) => `<option value="${t.value}" ${t.value === (card.textScale || 1) ? 'selected' : ''}>${t.name}</option>`).join('')}</select></label>
          ${!isOutro ? `<label><span>글 위치</span><select class="input pos" data-f="textPos">${(Object.keys(TEXT_POS_NAME) as TextPos[]).map((k) => `<option value="${k}" ${k === (card.textPos || 'auto') ? 'selected' : ''}>${TEXT_POS_NAME[k]}</option>`).join('')}</select></label>` : ''}
          ${src ? `<label><span>그림 자르기</span><select class="input pos" data-f="imgPos"><option value="top" ${pos === 'top' ? 'selected' : ''}>위</option><option value="center" ${pos === 'center' ? 'selected' : ''}>가운데</option><option value="bottom" ${pos === 'bottom' ? 'selected' : ''}>아래</option></select></label>` : ''}
        </div>
        <div class="design-line">
          ${isBody ? `<input class="input" data-f="label" placeholder="머리말 (예: 전환 · 비워도 됨)" aria-label="머리말" value="${esc(card.label)}">` : ''}
          <label class="chk" title="${isBody ? '카드 위에 머리말을 보여 줍니다' : '카드 위에 시리즈 이름을 보여 줍니다'}"><input type="checkbox" data-f="showLabel" ${card.showLabel ? 'checked' : ''}> ${isBody ? '머리말 보이기' : '시리즈 줄 보이기'}</label>
          ${isBody ? `<label class="chk" title="제목과 막대를 강조색으로"><input type="checkbox" data-f="accent" ${card.accent ? 'checked' : ''}> 강조 카드</label>` : ''}
        </div>
        ${isBody ? `<input class="input" data-f="title" placeholder="${layout === 'quote' ? '말한 사람 (선택, 예: 지수)' : '소제목 (선택)'}" aria-label="${layout === 'quote' ? '말한 사람' : '소제목'}" value="${esc(card.title)}">` : ''}
        ${!isOutro ? `<label class="scene-field"><span>그릴 장면${sceneStale(card) && (card.text.trim() || card.title.trim()) ? ' <em>글이 바뀌어 그릴 때 새로 써요</em>' : ''}</span><textarea class="input" data-f="scene" rows="2" placeholder="그림에 담을 장면 (영어 권장 · 비워 두면 그릴 때 AI가 써요)">${esc(card.scene)}</textarea></label>` : ''}
      </div>
      <div class="meta">
        <span class="kind">${KIND_NAME[card.kind]}${isCover ? ' · 훅은 25자 안팎' : ''}${isOutro ? ' · 60자 이내' : ''}</span>
        <button class="design-toggle" type="button" data-act="design" aria-expanded="${open}">${open ? '디자인 접기' : '디자인'}${!open && summary.length ? `<span class="sum">${esc(summary.join(' · '))}</span>` : ''}</button>
        <span class="count"></span>
        <button class="btn tiny" type="button" data-act="rewrite" ${!online() || (isOutro && work.outroKind === 'none') ? 'disabled' : ''}>${isCover ? '훅 다시' : '다시 쓰기'}</button>
      </div>
    </div>`;
}

function updateCount(row: HTMLElement, card: Card) {
  const el = row.querySelector('.count');
  if (!el) return;
  const n = countChars(card.text);
  const [lo, hi] = card.kind === 'cover' ? [0, 30] : card.kind === 'outro' ? [0, 60] : [40, 90];
  const bad = n > hi || (card.kind === 'body' && n > 0 && n < lo);
  el.textContent = `${n}자` + (n > hi ? ' · 조금 길어요' : bad ? ' · 조금 짧아요' : '');
  el.classList.toggle('over', bad);
}

const thumbCanvases: HTMLCanvasElement[] = [];

function buildCardList() {
  const list = $('cardList');
  list.innerHTML = '';
  const thumbs = $('thumbs');
  thumbs.innerHTML = '';
  thumbCanvases.length = 0;
  thumbSigs.length = 0;
  const H = cardHeight(work);
  work.cards.forEach((card, i) => {
    const row = document.createElement('div');
    row.className = `card-row ${card.kind}` + (i === current ? ' active' : '');
    row.dataset.i = String(i);
    row.innerHTML = cardRowHTML(card, i);
    list.appendChild(row);
    updateCount(row, card);

    const tb = document.createElement('button');
    tb.type = 'button';
    tb.setAttribute('aria-label', `${i + 1}번 카드`);
    if (card.kind === 'body') { tb.draggable = true; tb.title = `${i + 1}번 · 끌어서 순서 바꾸기`; }
    const tc = document.createElement('canvas');
    tc.width = 112; tc.height = Math.round((112 * H) / W);
    tb.appendChild(tc);
    thumbs.appendChild(tb);
    thumbCanvases.push(tc);
    tb.addEventListener('click', () => select(i));
  });
}

function refreshRow(i: number) {
  const row = $('cardList').querySelector<HTMLElement>(`.card-row[data-i="${i}"]`);
  if (!row) return;
  row.innerHTML = cardRowHTML(work.cards[i], i);
  updateCount(row, work.cards[i]);
  if (i === 0) renderRefBox(); // 「표지 그림 쓰기」 depends on the cover picture
}

function select(i: number) {
  if (i === current) return;
  current = Math.max(0, Math.min(TOTAL_CARDS - 1, i));
  document.querySelectorAll('.card-row').forEach((r, k) => r.classList.toggle('active', k === current));
  markShown();
  scheduleRender();
}
/** In 다듬기, the note or fix about the card the preview shows is marked. */
const markShown = () => document.querySelectorAll<HTMLElement>('#reviewBody [data-card], #proofBody [data-card]').forEach((el) => el.classList.toggle('on', Number(el.dataset.card) === current));

/** The preview beside 다듬기 turns to card i, to read a suggestion next to the card it is about. */
function showCard(i: number) {
  // on a phone the preview is not beside the panel: open the card instead
  if (!$('stage').offsetParent) { goCard(i); return; }
  select(i);
  markShown();
}

/** Shows card i for editing: the 카드 step, the card selected and scrolled to, and with `focus` its words ready to type. */
function goCard(i: number, focus = false) {
  setTab('cards', false);
  select(i);
  const row = $('cardList').querySelector<HTMLElement>(`.card-row[data-i="${i}"]`);
  row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (focus) row?.querySelector<HTMLElement>('textarea[data-f="text"], input[data-f="title"]')?.focus({ preventScroll: true });
}

/** Moves a body card to another body position (dragging thumbnails). */
function moveCard(from: number, to: number) {
  if (from === to || from < 1 || to < 1 || from > BODY_COUNT || to > BODY_COUNT) return;
  pushUndo();
  const [c] = work.cards.splice(from, 1);
  work.cards.splice(to, 0, c);
  current = to;
  save(); buildCardList(); scheduleRender(); scheduleReview();
  undoToast(`${from + 1}번 카드를 ${to + 1}번 자리로 옮겼어요.`);
}

function wireThumbDrag() {
  const thumbs = $('thumbs');
  let from = -1;
  const indexOf = (e: Event) => { const b = (e.target as HTMLElement).closest('button'); return b ? [...thumbs.children].indexOf(b) : -1; };
  const clear = () => thumbs.querySelectorAll('.drop-before, .drop-after, .dragging').forEach((b) => b.classList.remove('drop-before', 'drop-after', 'dragging'));
  thumbs.addEventListener('dragstart', (e) => {
    const i = indexOf(e);
    if (i < 1 || i > BODY_COUNT) { e.preventDefault(); return; }
    from = i;
    e.dataTransfer?.setData('text/plain', String(i));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    thumbs.children[i].classList.add('dragging');
  });
  thumbs.addEventListener('dragover', (e) => {
    const i = indexOf(e);
    if (from < 0 || i < 1 || i > BODY_COUNT) return;
    e.preventDefault();
    clear();
    thumbs.children[from].classList.add('dragging');
    if (i !== from) thumbs.children[i].classList.add(i < from ? 'drop-before' : 'drop-after');
  });
  thumbs.addEventListener('drop', (e) => {
    e.preventDefault();
    const i = indexOf(e);
    const f = from;
    from = -1; clear();
    if (f > 0 && i > 0) moveCard(f, i);
  });
  thumbs.addEventListener('dragend', () => { from = -1; clear(); });
}

function wireCardList() {
  const list = $('cardList');
  const rowOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('.card-row');
  list.addEventListener('focusin', (e) => { const r = rowOf(e); if (r) select(Number(r.dataset.i)); });
  list.addEventListener('click', (e) => {
    const r = rowOf(e); if (!r) return;
    const i = Number(r.dataset.i);
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!b) { select(i); return; }
    void onCardAction(b.dataset.act!, i);
  });
  list.addEventListener('input', (e) => {
    const r = rowOf(e); if (!r) return;
    const i = Number(r.dataset.i);
    const el = e.target as HTMLInputElement;
    const f = el.dataset.f; if (!f) return;
    const card = work.cards[i];
    if (f === 'outroKind') { void changeOutroKind(el.value as OutroKind); return; }
    if (f === 'imgPos') { card.imgPos = el.value as Card['imgPos']; save(); scheduleRender(); return; }
    if (f === 'textScale') { const v = Number(el.value); if (v === 1) delete card.textScale; else card.textScale = v; save(); scheduleRender(); return; }
    if (f === 'textPos') { if (el.value === 'auto') delete card.textPos; else card.textPos = el.value as TextPos; save(); scheduleRender(); return; }
    if (f === 'layout') {
      const before = layoutOf(card);
      card.layout = el.value as CardLayout;
      save(); refreshRow(i); scheduleRender();
      // the picture area changes shape between the top band and the whole card
      if (srcOf(card) && (before === 'stack') !== (layoutOf(card) === 'stack')) toast('배치가 바뀌어 그림 비율이 달라졌어요. 「자르기」로 맞추거나 다시 그려 보세요.', 4200);
      return;
    }
    pushUndoTyping();
    if (f === 'showLabel' || f === 'accent') (card as unknown as Record<string, boolean>)[f] = el.checked;
    else (card as unknown as Record<string, string>)[f] = el.value;
    // a scene the writer typed is theirs: it stays until the card's words change a lot again
    if (f === 'scene') { card.sceneFor = card.text; card.sceneByWriter = true; r.querySelector('.scene-field em')?.remove(); }
    updateCount(r, card);
    save(); scheduleRender(); scheduleReview();
  });
}

async function onCardAction(act: string, i: number) {
  const card = work.cards[i];
  select(i);
  if (act === 'design') {
    if (designAll) { designAll = false; $<HTMLInputElement>('designAll').checked = false; try { localStorage.setItem('cardnovel.designAll', '0'); } catch { /* fine */ } work.cards.forEach((c) => designOpen.add(c.id)); }
    if (designOpen.has(card.id)) designOpen.delete(card.id); else designOpen.add(card.id);
    refreshRow(i);
    $('cardList').querySelector<HTMLElement>(`.card-row[data-i="${i}"] [data-act="design"]`)?.focus();
    return;
  }
  if (act === 'up' || act === 'down') {
    const j = act === 'up' ? i - 1 : i + 1;
    if (j < 1 || j > BODY_COUNT) return;
    pushUndo();
    [work.cards[i], work.cards[j]] = [work.cards[j], work.cards[i]];
    current = j;
    save(); buildCardList(); scheduleRender();
    $('cardList').querySelector<HTMLElement>(`.card-row[data-i="${j}"] button[data-act="${act}"]`)?.focus();
  } else if (act === 'clear') {
    delete card.img; delete card.svg; delete card.imgSource;
    save(); refreshRow(i); scheduleRender();
  } else if (act === 'upload') {
    uploadTarget = i;
    const fi = $<HTMLInputElement>('fileInput');
    fi.value = '';
    fi.click();
  } else if (act === 'canva') {
    await openInCanva(i);
  } else if (act === 'canvaImport') {
    if (card.canvaDesignId) await importFromCanva(i, card.canvaDesignId);
  } else if (act === 'ai') {
    await drawOne(i);
  } else if (act === 'cands') {
    const p = work.imageAI.provider as 'gemini' | 'openai' | 'claude' | 'canvaai';
    const w0 = work, id = card.id;
    // the scene is written once the writer said yes to the cost, with the card marked busy meanwhile
    const prepare = async () => {
      const k = w0.cards.findIndex((c) => c.id === id);
      // 「모든 그림 그리기」 may have started drawing this card while the cost question was open: its mark stays on
      const mine = !artBusy.has(id);
      if (mine) { artBusy.add(id); refreshCardRow(w0, id); }
      try { if (k >= 0) await ensureScenes([k], undefined, w0); } finally { if (mine) { artBusy.delete(id); refreshCardRow(w0, id); } }
      // the card may have moved, or another work opened, while its scene was written
      return work === w0 ? work.cards.findIndex((c) => c.id === id) : -1;
    };
    await openCandidates(app, i, () => cardRefs(i, w0), IMG_NAME[p], p === 'canvaai' ? null : settings.prices[p] ?? 0, () => refreshCardRow(w0, id), prepare);
  } else if (act === 'rewrite') {
    await rewrite(i);
  }
}

async function changeOutroKind(k: OutroKind) {
  pushUndo();
  work.outroKind = k;
  const outro = work.cards[TOTAL_CARDS - 1];
  if (k === 'none') outro.text = '';
  save(); refreshRow(TOTAL_CARDS - 1); renderStoryPanel(); scheduleRender();
  const hasStory = work.cards.slice(1, -1).some((c) => c.text.trim());
  const ai = textAI();
  if (k !== 'none' && hasStory && ai && online()) {
    const busy = `${OUTRO_KINDS[k].name} 한 줄을 쓰는 중…`;
    setStatus($('composeStatus'), busy, 'busy');
    const w = work;
    try {
      const text = await writeOutro(w, k, ai);
      // another work opened, or another kind picked, while the line was written: this line is not wanted any more
      if (work !== w || w.outroKind !== k) { if ($('composeStatus').textContent === busy) setStatus($('composeStatus'), ''); return; }
      outro.text = text;
      save(); refreshRow(TOTAL_CARDS - 1); scheduleRender();
      setStatus($('composeStatus'), `마지막 장 덧붙임을 ${OUTRO_KINDS[k].name}(으)로 바꿨어요.`);
    } catch (e) { setStatus($('composeStatus'), aiMessage(e), 'error'); }
  }
}

async function rewrite(i: number) {
  const ai = textAI();
  if (!ai) { toast(`${PROVIDER_NAME[work.textAI.provider]} 키를 먼저 넣어 주세요.`); openSettings(); return; }
  const w = work;
  const card = w.cards[i];
  if (card.kind === 'outro') {
    pushUndo();
    let text: string;
    try { text = await writeOutro(w, w.outroKind, ai); } catch (e) { toast(aiMessage(e)); return; }
    if (work !== w) return; // another work is open now
    card.text = text;
    save(); refreshRow(i); scheduleRender();
    return;
  }
  const ask = await promptBox(card.kind === 'cover' ? '표지 훅을 어떻게 고칠까요? (비워도 됩니다)' : `${i + 1}번 카드를 어떻게 고칠까요? (비워도 됩니다)`, { placeholder: '예: 더 짧게, 긴장감 있게, 대사로', ok: '다시 쓰기' });
  if (ask === null) return;
  const row = $('cardList').querySelector<HTMLElement>(`.card-row[data-i="${i}"]`);
  const btn = row?.querySelector<HTMLButtonElement>('button[data-act="rewrite"]');
  if (btn) { btn.disabled = true; btn.textContent = '쓰는 중…'; }
  try {
    const text = await rewriteCard(w, i, ask, ai);
    if (work !== w) return; // another work is open now
    pushUndo();
    card.text = text;
    save(); scheduleRender(); renderReview(app);
  } catch (e) {
    toast(aiMessage(e));
  } finally {
    refreshCardRow(w, card.id);
  }
}

/* ================= pictures ================= */
/** Pictures sent along with a card's request: the character sheet first, then the cover (for the other cards). */
function cardRefs(i: number, w: Work = work, p: ImageProvider = w.imageAI.provider): CardRefs | null {
  if (p !== 'gemini' && p !== 'openai') return null;
  const chars = w.style.refImage ? dataUrlParts(w.style.refImage) : null;
  const cover = i !== 0 && w.cards[0].img ? dataUrlParts(w.cards[0].img) : null;
  return chars || cover ? { chars, cover } : null;
}

/** Redraws a card's row when its work is the open one (the card may have moved meanwhile). */
function refreshCardRow(w: Work, cardId: string) {
  if (work.id !== w.id) return;
  const i = work.cards.findIndex((c) => c.id === cardId);
  if (i >= 0) refreshRow(i);
}

/** Writes to stored copies one at a time, so two results for the same work do not overwrite each other. */
let storedWrites: Promise<unknown> = Promise.resolve();
/** Puts an AI result into the work `w` it was asked for, finding cards by id: the open work when that is still it,
 *  or else its stored copy (the writer may have opened another work while the AI worked). `change` must be safe to run twice. */
async function changeCards(w: Work, change: (find: (id: string) => Card | undefined) => void): Promise<void> {
  await changeWork(w, (t) => change((id) => t.cards.find((c) => c.id === id)));
}

/** changeCards for a change to more than the cards: `change` gets the open copy of `w`'s work, or its stored one.
 *  Returns true when the change went onto the open work. `change` must be safe to run twice. */
async function changeWork(w: Work, change: (target: Work) => void): Promise<boolean> {
  if (work.id === w.id) { change(work); save(); return true; }
  const update = storedWrites.then(async () => {
    await writing; // its last save, if one is still under way
    const stored = await works.get(w.id);
    if (!stored) return;
    change(stored);
    stored.updatedAt = Math.max(Date.now(), (stored.updatedAt || 0) + 1);
    await works.put(stored);
  });
  storedWrites = update.catch(() => undefined);
  await update;
  // opened again while it was being written
  if (work.id === w.id) { change(work); save(); return true; }
  return false;
}

const setPicture = (c: Card, out: { img?: string; svg?: string }, source: ImageProvider) => {
  delete c.img; delete c.svg;
  if (out.img) c.img = out.img;
  if (out.svg) c.svg = out.svg;
  c.imgSource = source;
  c.imgPos = 'center';
};

/** Draws card i of `w` (the open work when asked). The picture goes to that card even if it moved or another work was opened meanwhile. */
/** `onlyIf`: put the picture only on a card that still passes it (「모든 그림 그리기」 leaves a picture placed meanwhile).
 *  `ai`: the picture AI to draw with (「모든 그림 그리기」 keeps the one the writer said yes to, even if it is changed meanwhile). */
async function drawOne(i: number, signal?: AbortSignal, quiet = false, w: Work = work, onlyIf?: (c: Card) => boolean, ai: ImageAI | null = imageAI()): Promise<boolean> {
  const card = w.cards[i];
  if (!ai) {
    toast(`${IMG_NAME[work.imageAI.provider]} 키를 먼저 넣어 주세요.`);
    openSettings();
    return false;
  }
  if (artBusy.has(card.id)) return false;
  artBusy.add(card.id);
  refreshCardRow(w, card.id);
  // where the card is now: it can be moved while its scene is written or its picture drawn
  const at = () => w.cards.indexOf(card);
  const here = () => work.id === w.id;
  // a picture the writer puts on the card while this one is drawn stays (the one it had is still replaced)
  const startSrc = srcOf(card) ?? '';
  const keep = onlyIf ?? ((c: Card) => { const now = srcOf(c) ?? ''; return !now || now === startSrc; });
  try {
    if (!quiet) {
      await ensureScenes([i], signal, w);
      if (here()) setStatus($('artStatus'), `${at() + 1}번 카드 그림을 그리는 중…`, 'busy');
    }
    if (at() < 0) return false;
    const out = await drawCard(w, at(), ai, cardRefs(at(), w, ai.provider), signal);
    let placed = false;
    await changeCards(w, (find) => { const c = find(card.id); if (c && keep(c)) { setPicture(c, out, ai.provider); placed = true; } });
    if (!quiet && here()) {
      const n = work.cards.findIndex((c) => c.id === card.id) + 1;
      setStatus($('artStatus'), placed ? `${n}번 카드 그림을 넣었어요.${usageNote()}` : `${n}번 카드에는 그리는 동안 직접 넣은 그림이 있어 그대로 두었어요.`);
    }
    return placed;
  } catch (e) {
    if (!quiet) artError(e);
    if (quiet) throw e;
    return false;
  } finally {
    artBusy.delete(card.id);
    refreshCardRow(w, card.id);
    scheduleRender();
  }
}

/** Before drawing: cards whose words changed a lot since their scene was written (or that have none) get a new scene,
 *  all in one text-AI request, so the picture shows what the card says now. Without a text AI the old scenes are used. */
/** 연출 정리 not done yet, or the words changed since: worth one request before drawing many pictures. */
const needsDirection = (w: Work) => w.cards.some((c) => c.kind === 'body' && c.text.trim()) && w.style.directedFor !== directionSig(w);

/** the 연출 정리 under way: starting it again for the same work waits for that one instead of paying for a second */
let directing: { id: string; run: Promise<boolean> } | null = null;
/** 연출 정리: one request over the whole story; the scenes and looks it writes go into every picture prompt. */
function runDirect(w: Work = work, signal?: AbortSignal): Promise<boolean> {
  if (directing && directing.id === w.id) return directing.run;
  const mine = { id: w.id, run: directOnce(w, signal) };
  directing = mine;
  const done = () => { if (directing === mine) directing = null; };
  mine.run.then(done, done);
  return mine.run;
}
async function directOnce(w: Work, signal?: AbortSignal): Promise<boolean> {
  const ai = textAI();
  if (!ai) { toast(`${PROVIDER_NAME[work.textAI.provider]} 키가 필요해요. 설정에서 넣어 주세요.`); openSettings(); return false; }
  if (!online()) { toast('인터넷 연결이 필요해요.'); return false; }
  const btn = $<HTMLButtonElement>('btnDirect');
  btn.disabled = true;
  if (work === w) setStatus($('artStatus'), '이야기 전체를 읽고 인물 생김새와 장면을 정리하는 중…', 'busy');
  try {
    const d = await askDirection(w, ai, signal);
    // a version first, so the scenes and looks it replaces can be had back
    await keepVersion('direct', work.id === w.id ? work : w);
    // onto the open copy of the work (the writer may have opened it again meanwhile), or else its stored copy
    let r = { scenes: 0, characters: false };
    // on the open work it is a step of its own: Ctrl+Z right after takes back just the direction
    if (await changeWork(w, (t) => { if (t === work) pushUndo(true); r = applyDirection(t, d); })) {
      renderStyle(); buildCardList();
      setStatus($('artStatus'), `연출을 정리했어요: 장면 ${r.scenes}장${r.characters ? ', 인물 생김새' : ' (인물 생김새는 직접 쓰신 대로 두었어요)'}.`);
    }
    return true;
  } catch (e) {
    if (work === w) setStatus($('artStatus'), aiMessage(e), 'error');
    throw e;
  } finally {
    btn.disabled = false;
  }
}

async function ensureScenes(indices: number[], signal?: AbortSignal, w: Work = work): Promise<void> {
  const stale = indices.filter((i) => { const c = w.cards[i]; return sceneStale(c) && !!(c.text.trim() || c.title.trim()); });
  const ai = textAI();
  if (!stale.length || !ai || !online()) return;
  const line = `글이 바뀐 카드 ${stale.length}장의 그림 장면을 먼저 다시 쓰는 중…`;
  setStatus($('artStatus'), line, 'busy');
  const ids = stale.map((i) => w.cards[i].id);
  // the scenes as sent: a copy whose scene the writer typed meanwhile keeps theirs
  const sent = new Map(stale.map((i) => [w.cards[i].id, w.cards[i].scene]));
  try {
    if (await refreshScenes(w, stale, ai, signal)) {
      // onto the open copy of the work, or its stored one, when another work or another copy was opened meanwhile
      await changeCards(w, (find) => ids.forEach((id) => {
        const c = find(id), from = w.cards.find((x) => x.id === id);
        if (c && from && c !== from && c.scene === sent.get(id) && !(c.sceneByWriter && !sceneStale(c))) { c.scene = from.scene; c.sceneFor = from.sceneFor; delete c.sceneByWriter; }
      }));
      ids.forEach((id) => refreshCardRow(w, id));
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    // the pictures can still be drawn from the scenes there are
  } finally {
    // not left spinning when no drawing line follows (「후보」)
    if ($('artStatus').textContent === line) setStatus($('artStatus'), '');
  }
}
/** After drawing with Canva AI: how much of the allowance is used, or that Canva did not say. */
const usageNote = () => {
  const u = work.imageAI.provider === 'canvaai' ? canvaUsage() : null;
  if (!u) return '';
  if (u.pct === null) return ' Canva가 AI 사용량을 알려 주지 않았어요.';
  return ` Canva AI 사용량 ${u.pct}%${u.missing ? ' (이번엔 알려 주지 않아 지난 값)' : ''}.`;
};
const when = (ms: number, time = true) => new Date(ms).toLocaleString('ko-KR', time ? { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { month: 'long', day: 'numeric' });
/** The Canva line's allowance part: the last figure Canva gave and when, when it resets, and Canva's own page. */
function canvaUsageHTML(): string {
  const u = canvaUsage();
  const link = `<a href="${esc(u?.link || CANVA_USAGE_HELP)}" target="_blank" rel="noopener">Canva에서 사용량 보기</a>`;
  if (!u) return `AI 사용량은 그림을 한 장 그리면 여기에 보여요. ${link}`;
  if (u.pct === null) return `Canva가 AI 사용량을 알려 주지 않았어요. ${link}`;
  const notes = [`${when(u.at)} 기준`, u.resetsAt ? `${when(u.resetsAt * 1000, false)} 초기화` : '', u.missing ? '마지막 그림에선 알려 주지 않음' : ''].filter(Boolean).join(' · ');
  return `AI 사용량 <b>${u.pct}%</b> (${esc(notes)}) ${link}`;
}

/** Shows why a picture failed; when the Canva connection is the problem, with the button that fixes it. */
function artError(e: unknown, prefix = '') {
  const st = $('artStatus');
  if (e instanceof CanvaError && (e.code === 'not_connected' || e.code === 'ai_scope')) {
    st.className = 'status error';
    st.innerHTML = `${esc(prefix + canvaMessage(e))} <button class="btn tiny primary" type="button" data-a="canvaLogin">Canva 연결하기</button>`;
    st.querySelector('[data-a="canvaLogin"]')!.addEventListener('click', () => void goCanvaLogin());
    return;
  }
  setStatus(st, prefix + pictureMessage(e), 'error');
}

async function drawAll() {
  if (artCtl) return; // already drawing
  const ai = imageAI();
  if (!ai) { toast(`${IMG_NAME[work.imageAI.provider]} 키를 먼저 넣어 주세요.`); openSettings(); return; }
  if (ai.provider === 'canvaai') {
    const connected = await canvaStatus();
    if (connected === null) { toast(CANVA_MESSAGES.unavailable); return; }
    if (!connected) { artError(new CanvaError('not_connected')); return; }
  }
  // the work these pictures are for: drawing stops when another work (or another copy of it) is opened
  const w0 = work;
  let targets = w0.cards.map((c, i) => ({ c, i })).filter(({ c }) => c.kind !== 'outro' && !srcOf(c)).map(({ i }) => i);
  if (!targets.length) {
    if (!(await confirmBox('모든 카드에 그림이 있어요. 표지와 본문 19장을 모두 다시 그릴까요?', { ok: '모두 다시 그리기' }))) return;
    targets = w0.cards.map((_, i) => i).filter((i) => w0.cards[i].kind !== 'outro');
    await keepVersion('draw', w0);
  }
  const direct = !!textAI() && needsDirection(w0);
  const staleN = textAI() && !direct ? targets.filter((i) => sceneStale(w0.cards[i])).length : 0;
  const sceneLine = direct ? ['그리기 전에 글 AI가 이야기 전체를 읽고 인물 생김새와 장면을 이어지게 정리해요 (연출 정리, 한 번에).']
    : staleN ? [`글이 바뀐 ${staleN}장은 그리기 전에 그림 장면을 글 AI로 다시 써요 (한 번에).`] : [];
  const ok = ai.provider === 'canvaai'
    ? await confirmBox(`그림 ${targets.length}장을 Canva AI로 그립니다. 연결한 Canva 계정의 AI 사용량이 장마다 차감돼요.`, {
      ok: '그리기', detail: [
        '돈은 이 앱에서 따로 나가지 않아요. Canva 요금제의 AI 사용 한도 안에서 그려요.',
        '장당 20~40초쯤 걸려요. 한도에 닿으면 거기서 멈추고, 그린 그림은 남아요.',
        '그림체 지시문과 인물 생김새를 장마다 함께 보내 그림체를 맞춰요.',
        ...sceneLine,
      ],
    })
    : await confirmBox(`그림 ${targets.length}장을 ${IMG_NAME[ai.provider]}(으)로 그립니다. 예상 비용은 약 $${((settings.prices[ai.provider] ?? 0) * targets.length).toFixed(2)}예요.`, {
      ok: '그리기', detail: [
        `이번 달 지금까지 추정 ${money(await monthTotal(app))}${settings.monthlyBudget ? ` (예산 ${money(settings.monthlyBudget)})` : ''}.`,
        '장당 단가는 설정에서 고칠 수 있어요.',
        ai.provider === 'claude' ? 'Claude SVG는 장당 몇 초~30초 걸려요.' : '표지를 먼저 그리고, 그 그림을 참고해 나머지 그림체를 맞춰요.',
        ...sceneLine,
      ],
    });
  // a second click while the cost question was open, or another work opened meanwhile
  if (!ok || artCtl || work !== w0) return;
  const ctl = new AbortController();
  artCtl = ctl;
  const signal = ctl.signal;
  $('btnArtStop').hidden = false;
  $<HTMLButtonElement>('btnArtAll').disabled = true;
  let done = 0, failed = 0, stop: unknown = null;
  const total = targets.length;
  const open = () => work === w0;
  const status = () => { if (open()) setStatus($('artStatus'), `그림 그리는 중… ${done + failed} / ${total}`, 'busy'); };
  // by card id: cards can be moved while the scenes are written and the pictures drawn
  const ids = targets.map((i) => w0.cards[i].id);
  // the pictures as they were when the run started: one the writer puts on a card meanwhile stays
  const startSrc = new Map(ids.map((id) => [id, srcOf(w0.cards.find((c) => c.id === id)!) ?? '']));
  const kept = new Set<string>();
  const unchanged = (c: Card) => { const same = (srcOf(c) ?? '') === startSrc.get(c.id); if (!same) kept.add(c.id); return same; };
  if (direct) await runDirect(w0, signal).catch(() => undefined); // draws with the scenes there are if it fails
  try { await ensureScenes(targets, signal, w0); } catch { /* stopped: handled below */ }
  status();
  const one = async (id: string) => {
    const i = w0.cards.findIndex((c) => c.id === id);
    if (i < 0 || !unchanged(w0.cards[i])) { status(); return; }
    try { if (await drawOne(i, signal, true, w0, unchanged, ai)) done++; } catch (e) {
      failed++;
      if (e instanceof AiError && ['rate_limited', 'invalid_key', 'no_key', 'cancelled', 'forbidden'].includes(e.code)) stop = e;
      if (e instanceof CanvaError && CANVA_STOP.includes(e.code)) stop = e;
      // the first three all failing means the rest would too: stop and show why, instead of failing every card
      if (!stop && !done && failed >= 3) stop = e;
    }
    status();
  };
  // the cover first, so the other cards can follow its look
  if (targets[0] === 0) { const cover = ids.shift()!; if (open() && !signal.aborted) await one(cover); }
  const queue = [...ids];
  const worker = async () => { while (queue.length && !signal.aborted && !stop && open()) await one(queue.shift()!); };
  // Canva AI allows 20 pictures a minute per writer and each takes 20–40 s, so three at a time; the others two
  await Promise.all(Array.from({ length: ai.provider === 'canvaai' ? 3 : 2 }, worker));
  if (artCtl === ctl) artCtl = null;
  $('btnArtStop').hidden = true;
  // back on only for a picture AI that draws by itself: the writer may have switched to 올리기 or Canva meanwhile
  { const p = work.imageAI.provider; $<HTMLButtonElement>('btnArtAll').disabled = p === 'canva' || p === 'upload' || !online(); }
  const keptNote = kept.size ? ` 그리는 동안 직접 넣은 ${kept.size}장은 그대로 두었어요.` : '';
  if (signal.aborted) setStatus($('artStatus'), `중단했어요. ${done}장은 넣었습니다.${keptNote}`);
  else if (!open()) setStatus($('artStatus'), `작품이 바뀌어 그리기를 멈췄어요. 그때까지 그린 ${done}장은 원래 작품에 넣었어요.`);
  else if (stop) artError(stop, done ? `${done}장은 넣었습니다. ` : '');
  else if (failed) {
    const st = $('artStatus');
    st.className = 'status';
    st.innerHTML = `${esc(`${done}장을 넣었고 ${failed}장은 실패했어요.${keptNote}${usageNote()}`)} <button class="btn tiny primary" type="button" data-a="artRetry">빠진 ${failed}장 다시 그리기</button>`;
    st.querySelector('[data-a="artRetry"]')!.addEventListener('click', () => void drawAll());
  } else setStatus($('artStatus'), kept.size ? `그림 ${done}장을 넣었어요.${keptNote}${usageNote()}` : `그림 ${done}장을 모두 넣었어요.${usageNote()}`);
}

async function onUpload(file: File) {
  const i = uploadTarget;
  uploadTarget = null;
  if (i === null || !file) return;
  if (!file.type.startsWith('image/')) { toast('이미지 파일을 골라 주세요.'); return; }
  const w = work; // the work it was chosen for
  const url = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
  if (i === -1) {
    const ref = await shrinkImage(url, 1280);
    if (await changeWork(w, (t) => { t.style.refImage = ref; })) { renderRefBox(); toast('인물 기준 그림을 넣었어요.'); }
    return;
  }
  await setCardPicture(i, url, work.imageAI.provider === 'canva' ? 'canva' : 'upload');
}

/** Puts a picture (a data URL) on card `i` of the open work, found again by id after it is made smaller
 *  (the card may move meanwhile). False when the card or the work is gone by then. */
async function setCardPicture(i: number, url: string, source: ImgSource): Promise<boolean> {
  const w0 = work, id = work.cards[i]?.id;
  if (!id || !url.startsWith('data:image/')) return false;
  const img = await shrinkImage(url);
  if (work.id !== w0.id) return false;
  const card = work.cards.find((c) => c.id === id);
  if (!card) return false;
  delete card.svg;
  card.img = img;
  card.imgSource = source;
  card.imgPos = 'center';
  save(); refreshCardRow(work, id); scheduleRender();
  return true;
}

/** A picture pasted (Ctrl+V / ⌘V) on the cards step goes onto the selected card, unless the writer is typing in a field.
 *  The Gemini helper takes its own pastes; other windows take none. */
function onPastePicture(e: ClipboardEvent) {
  if (geminiHelperOpen() || !$('modal').hidden) return;
  const onCards = isPhone() ? currentTab() === 'cards' : document.body.dataset.left === 'cards';
  if (!onCards) return;
  const file = pastedImage(e.clipboardData);
  if (!file) return;
  const i = pasteTarget(document.activeElement, current);
  if (i === null) {
    // a picture alone pasted into a text field: the field takes nothing, so say how it reaches the card
    if (!e.clipboardData?.getData('text/plain')) toast('그림은 글 칸 밖(카드의 빈 곳)을 누른 뒤 붙여넣으면 고른 카드에 들어가요.');
    return;
  }
  e.preventDefault();
  const w0 = work, before = work.cards[i];
  // the picture it replaces, so a paste by mistake can be put back from the notice
  const prev = before && srcOf(before) ? { id: before.id, img: before.img, svg: before.svg, imgSource: before.imgSource, imgPos: before.imgPos } : null;
  void (async () => {
    const url = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
    if (!(await setCardPicture(i, url, work.imageAI.provider === 'canva' ? 'canva' : 'upload'))) return;
    const msg = `붙여넣은 그림을 ${String(i + 1).padStart(2, '0')}번 카드에 넣었어요.`;
    const pasted = work.cards.find((c) => c.id === before.id)?.img;
    if (!prev) { toast(msg); return; }
    toast(msg, 6500, { label: '되돌리기', run: () => {
      const c = work.id === w0.id ? work.cards.find((k) => k.id === prev.id) : undefined;
      if (!c || c.img !== pasted) { toast('그 뒤에 그림이 또 바뀌어 되돌리지 않았어요.'); return; }
      delete c.img; delete c.svg; delete c.imgSource;
      if (prev.img) c.img = prev.img;
      if (prev.svg) c.svg = prev.svg;
      if (prev.imgSource) c.imgSource = prev.imgSource;
      c.imgPos = prev.imgPos;
      save(); refreshCardRow(work, c.id); scheduleRender();
      toast('원래 그림으로 되돌렸어요.');
    } });
  })();
}

const geminiDeps: GeminiDeps = {
  needsDirection: () => !!textAI() && needsDirection(work),
  direct: () => runDirect(),
  setPicture: (i, url) => setCardPicture(i, url, 'gemini-app'),
  setRef: async (url) => {
    const w = work, ref = await shrinkImage(url, 1280);
    if (await changeWork(w, (t) => { t.style.refImage = ref; })) renderRefBox();
  },
};

/* ================= compose ================= */
async function runCompose() {
  const story = $<HTMLTextAreaElement>('story').value.trim();
  const st = $('composeStatus');
  if (!story) { setStatus(st, '이야기를 먼저 넣어 주세요.', 'error'); return; }
  const mode = work.source.mode;
  const eff = mode === 'auto' ? detectMode(story) : mode;
  const ai = textAI();
  if (!ai && eff !== 'split') { setStatus(st, `${PROVIDER_NAME[work.textAI.provider]} 키가 필요해요. 설정에서 넣어 주세요.`, 'error'); openSettings(); return; }
  if (ai && !online()) { setStatus(st, '인터넷 연결이 필요해요.', 'error'); return; }

  let split;
  if (eff === 'split') {
    split = splitManuscript(story);
    if (split.changes.length) {
      const ok = await confirmBox(`원고 ${split.originalCount}쪽을 본문 18장으로 맞춥니다.`, { ok: '이대로 맞추기', detail: split.changes });
      if (!ok) return;
    }
  }
  const hasWork = work.cards.some((c) => c.text.trim());
  if (hasWork && !(await confirmBox('지금 카드를 새 이야기로 바꿀까요? 글이 그대로인 카드의 그림만 남겨요.', { ok: '바꾸기' }))) return;

  if (hasWork) await keepVersion('compose');
  // the work being composed: while the AI writes, the writer may change its look, or open another work
  const w0 = work;
  pushUndo();
  const step = undoStack[undoStack.length - 1];
  const before = w0.cards.map((c) => c.text);
  composeCtl = new AbortController();
  $('btnComposeStop').hidden = false;
  $<HTMLButtonElement>('btnCompose').disabled = true;
  setStatus(st, ai ? `${PROVIDER_NAME[ai.provider]}가 20장을 구성하는 중… (보통 20초~1분)` : '원고를 카드에 앉히는 중…', 'busy');
  try {
    const seriesCtx = ai ? await seriesContext(ai, composeCtl.signal, w0) : undefined;
    if (seriesCtx?.previous.length) setStatus(st, `${PROVIDER_NAME[ai!.provider]}가 앞 회 ${seriesCtx.previous.length}편을 이어 ${w0.episode}화 20장을 구성하는 중…`, 'busy');
    else if (seriesCtx?.bible) setStatus(st, `${PROVIDER_NAME[ai!.provider]}가 시리즈 설정집을 지키며 20장을 구성하는 중…`, 'busy');
    const draft: Work = JSON.parse(JSON.stringify(w0));
    const styleBefore = draft.style;
    const r = await compose(draft, story, mode, $<HTMLSelectElement>('outroKind').value as OutroKind, ai, composeCtl.signal, split, seriesCtx);
    if (r.mode === 'split' || r.usedAI) {
      draft.cards.forEach((c, i) => { if (c.text !== before[i]) { delete c.img; delete c.svg; delete c.imgSource; } });
    }
    if (ai && draft.outroKind !== 'none' && !draft.cards[TOTAL_CARDS - 1].text) {
      try { draft.cards[TOTAL_CARDS - 1].text = await writeOutro(draft, draft.outroKind, ai, composeCtl.signal); } catch { /* the writer can fill it in */ }
    }
    // only what composing writes goes in: a theme, handle or picture changed meanwhile stays,
    // and so does story text typed while the AI wrote (the cards are made from the text as it was)
    let storyKept = false;
    const take = (to: Work) => {
      if ((to.source?.text ?? '').trim() === story) to.source = draft.source; else storyKept = true;
      to.cards = draft.cards; to.outroKind = draft.outroKind;
      to.caption = draft.caption; to.hashtags = draft.hashtags; to.summary = draft.summary;
      if (draft.style !== styleBefore) to.style = draft.style; // the AI's art style was taken
    };
    void keepStorage();
    if (work.id !== w0.id) {
      // another work is open now: it stays open, and the cards go to the work they were made for
      const stored = await works.get(w0.id);
      if (stored) { take(stored); stored.updatedAt = Math.max(Date.now(), (stored.updatedAt || 0) + 1); await works.put(stored); }
      setStatus(st, `「${workTitle(draft)}」 20장 구성을 마쳤어요. 보관함에서 열어 보세요.`);
      return;
    }
    take(work);
    current = 0;
    save(); renderAllUI();
    const styleNote = r.usedAI && work.style.preset === 'ai' ? ` 그림체 제안: ${work.style.name}.` : '';
    setStatus(st, `20장 구성을 마쳤어요.${styleNote} 아래에서 다듬고 그림을 그려 보세요.${!ai && r.mode === 'split' ? ' (AI 키가 없어 장면 설명·그림체 제안은 비워 두었어요.)' : ''}${storyKept ? ' 만드는 동안 고친 이야기는 이야기 칸에 그대로 두었어요. 카드는 고치기 전 글로 만들었어요.' : ''}`);
    setTab('cards');
  } catch (e) {
    // only this run's step: after another work was opened (or more edits were made), the others stay
    const k = undoStack.lastIndexOf(step);
    if (k >= 0) undoStack.splice(k, 1);
    $<HTMLButtonElement>('btnUndo').disabled = !undoStack.length;
    setStatus(st, aiMessage(e), (e as AiError)?.code === 'cancelled' ? '' : 'error');
  } finally {
    composeCtl = null;
    $('btnComposeStop').hidden = true;
    $<HTMLButtonElement>('btnCompose').disabled = false;
  }
}

/** Episode 2 and later: the earlier episodes' summaries (written now where missing) go to the writer. */
async function seriesContext(ai: TextAI, signal: AbortSignal, w: Work): Promise<SeriesContext | undefined> {
  if (!seriesName(w)) return undefined;
  const bible = bibleText(await loadBible(w.series));
  const prev = w.episode && w.episode >= 2 ? previousEpisodes(await works.all(), w) : [];
  if (!prev.length) return bible ? { previous: [], bible } : undefined;
  for (const p of prev) {
    if (p.summary?.trim() || !p.cards.some((c) => c.text.trim())) continue;
    setStatus($('composeStatus'), `${p.episode}화 줄거리를 정리하는 중…`, 'busy');
    try { p.summary = await summarize(p, ai, signal); await works.put(p); } catch (e) { if ((e as AiError)?.code === 'cancelled') throw e; }
  }
  return { previous: prev.map(asPrev), keepStyle: prev[prev.length - 1].style.prompt === w.style.prompt, bible };
}

/** Starts the next episode of `fromId`'s series with the same look, art style and character picture. */
async function startNextEpisode(fromId: string) {
  await persist(true);
  const all = await works.all();
  const from = fromId === work.id ? work : all.find((w) => w.id === fromId);
  if (!from) return;
  if (!seriesName(from)) { toast('시리즈 이름을 먼저 넣어 주세요. 같은 시리즈 이름끼리 회차가 이어져요.'); return; }
  // the first work of a series becomes 1화; a one-off in a series that already has episodes stays as it is
  if (!from.episode && !all.some((w) => w.id !== from.id && w.episode && seriesName(w) === seriesName(from))) {
    from.episode = 1;
    await works.put(from);
    const i = all.findIndex((w) => w.id === from.id); if (i >= 0) all[i] = from;
  }
  if (!from.summary && from.cards.some((c) => c.text.trim())) {
    const ai = textAI();
    if (ai && online()) {
      setStatus($('composeStatus'), `${from.episode}화 줄거리를 정리하는 중…`, 'busy');
      try { from.summary = await summarize(from, ai); await works.put(from); } catch { /* summarized again at compose time */ }
    }
  }
  await keepVersion('leave');
  await switchTo(nextEpisodeWork(from, defaults(), nextEpisodeNumber(all, from.series)));
  lastTimedVersion = Date.now();
  current = 0; undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true;
  save(); renderAllUI();
  setStatus($('composeStatus'), `「${seriesLine(work)}」 작업을 시작했어요. 이번 회 줄거리를 넣고 「카드로 만들기」를 누르면 앞 회와 이어지게 써요. 그림체와 인물 기준 그림도 그대로 가져왔어요.`);
  $('storyPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('story').focus();
}

/* ================= preview ================= */
let renderTimer = 0, rendering = false, renderAgain = false;
function scheduleRender() { clearTimeout(renderTimer); renderTimer = window.setTimeout(() => void renderPreview(), 60); }
const stage = () => $<HTMLCanvasElement>('stage');

/** What each thumbnail was last drawn from; unchanged cards are not redrawn. */
const thumbSigs: string[] = [];
const yieldToBrowser = () => new Promise<void>((r) => setTimeout(r, 0));
let offCanvas: HTMLCanvasElement | null = null;

async function renderPreview() {
  if (rendering) { renderAgain = true; return; }
  rendering = true;
  try {
    // the card being edited first, so typing shows at once
    const H = cardHeight(work);
    const sc = stage();
    if (sc.height !== H) sc.height = H;
    document.documentElement.style.setProperty('--card-ar', `1080 / ${H}`);
    await ensureFonts(work);
    // the card the stage shows: another card can be picked while the thumbnails below are drawn
    const shown = current;
    await renderCard(sc.getContext('2d')!, work, shown);
    $('pagerText').textContent = `${current + 1} / ${TOTAL_CARDS}`;
    $('mPagerText').textContent = `${current + 1} / ${TOTAL_CARDS}`;
    paintMini();
    document.querySelectorAll('#thumbs button').forEach((b, i) => b.classList.toggle('active', i === current));
    document.querySelectorAll('.card-row').forEach((r, i) => r.classList.toggle('active', i === current));

    // then the thumbnails that changed, one at a time, giving way to the next keystroke
    if (!offCanvas) offCanvas = document.createElement('canvas');
    const off = offCanvas;
    if (off.width !== W) off.width = W;
    if (off.height !== H) off.height = H;
    const octx = off.getContext('2d')!;
    const look = lookSig(work);
    const th = Math.round((112 * H) / W);
    for (let i = 0; i < work.cards.length; i++) {
      if (renderAgain) break;
      const tc = thumbCanvases[i];
      if (!tc) continue;
      const sig = cardSig(work, i, look);
      if (thumbSigs[i] === sig && tc.height === th) continue;
      if (tc.height !== th) tc.height = th;
      if (i === shown) octx.drawImage(sc, 0, 0); else await renderCard(octx, work, i);
      const x = tc.getContext('2d')!;
      x.clearRect(0, 0, tc.width, tc.height);
      x.drawImage(off, 0, 0, W, H, 0, 0, tc.width, tc.height);
      thumbSigs[i] = sig;
      await yieldToBrowser();
    }
  } finally {
    rendering = false;
    if (renderAgain) { renderAgain = false; scheduleRender(); }
  }
}

function renderLook() {
  const r = ratioOf(work.ratio);
  document.querySelectorAll<HTMLButtonElement>('#ratioSeg button').forEach((b) => b.classList.toggle('active', b.dataset.v === work.ratio));
  $('ratioHint').textContent = r.hint + (r.instagramApi ? '' : ' · 인스타 API 직접 게시는 1:1·4:5만 돼요(공유는 가능).');
  $('sizeTag').textContent = `카드 20장 · 1080×${r.h}`;
  const swatch = (t: { bg: [string, string]; accent: string; name: string }, attrs: string, active: boolean, mine = false) =>
    `<button type="button" class="theme ${active ? 'active' : ''} ${mine ? 'mine' : ''}" ${attrs} style="--sw-accent:${esc(t.accent)}"><span class="swatch" style="background:linear-gradient(135deg, ${esc(t.bg[0])}, ${esc(t.bg[1])})"></span>${esc(t.name)}</button>`;
  const customId = work.theme === 'custom' ? work.customTheme?.id : undefined;
  const saved = settings.customThemes;
  // a work may carry a custom theme that is not (or no longer) in this device's list: show it too
  const extra = work.theme === 'custom' && work.customTheme && !saved.some((t) => t.id === customId) ? [work.customTheme] : [];
  $('themes').innerHTML = (Object.keys(THEMES) as ThemeKey[]).map((k) => swatch(THEMES[k], `data-k="${k}"`, k === work.theme)).join('')
    + [...saved, ...extra].map((t) => swatch(t, `data-c="${esc(t.id)}" title="내 테마"`, t.id === customId, true)).join('');
  $('btnThemeEdit').hidden = !(customId && saved.some((t) => t.id === customId));
  $<HTMLInputElement>('brandOn').checked = !!work.brand;
  $('brandHint').textContent = brandHint(work) || '카드 구석에 로고나 핸들을 넣어요.';
  $<HTMLSelectElement>('font').innerHTML = FONT_CHOICES.map((f) => `<option value="${esc(f.value)}" ${f.value === work.font ? 'selected' : ''}>${esc(f.label)}</option>`).join('');
  $<HTMLInputElement>('series').value = work.series;
  $<HTMLInputElement>('episode').value = work.episode ? String(work.episode) : '';
  $<HTMLInputElement>('handle').value = work.handle;
  $<HTMLInputElement>('follow').value = work.follow;
}

function renderAllUI() {
  renderStoryPanel();
  renderStyle();
  renderLook();
  buildCardList();
  renderReview(app);
  renderProof(app);
  renderFinishBox(app);
  renderStepStatus();
  renderPrecheck(app);
  renderNextWork();
  void renderTextAI();
  void renderImageAI();
  scheduleRender();
}

/* ================= settings ================= */
type SettingsPane = 'keys' | 'defaults' | 'prices' | 'connect';
const PANE_NAME: Record<SettingsPane, string> = { keys: 'AI 키', defaults: '새 작품 기본값', prices: '가격 · 품질', connect: '연결' };
/** A Google OAuth web client ID looks like 1234567890-abc123.apps.googleusercontent.com */
const isGoogleClientId = (s: string): boolean => /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(s);

function openSettings(pane: SettingsPane = 'keys') {
  const keyRow = (p: TextProvider, label: string, help: string) => `
    <div class="key-row" data-p="${p}">
      <div class="field">
        <label for="key-${p}">${label}</label>
        <input class="input" id="key-${p}" type="password" autocomplete="off" spellcheck="false" placeholder="${settings.keys[p] ? maskKey(settings.keys[p]) + ' 저장됨' : help}">
      </div>
      <button class="btn primary" type="button" data-a="save">확인·저장</button>
      <button class="btn" type="button" data-a="del" ${settings.keys[p] ? '' : 'disabled'}>지우기</button>
      <div class="state" data-state></div>
    </div>`;
  openModal(`
    <div class="panel-head"><h2>설정</h2><button class="btn icon" type="button" data-a="close" aria-label="닫기"><svg viewBox="0 0 24 24"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4l-6.3 6.3-1.4-1.4L9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z"/></svg></button></div>
    <div class="seg set-tabs" id="setTabs" role="tablist">${(Object.keys(PANE_NAME) as SettingsPane[]).map((k) => `<button type="button" role="tab" data-pane="${k}">${PANE_NAME[k]}${k === 'keys' ? `<small>${(['anthropic', 'google', 'openai'] as const).filter((p) => settings.keys[p]).length}/3</small>` : ''}</button>`).join('')}</div>
    <div class="scroll">
      <div class="set-pane" data-pane="keys">
      <div class="warn">API 키는 이 기기의 브라우저에만 저장되고, 해당 AI 회사로만 보내요. 공용 기기에서는 쓰지 말고, 각 회사 콘솔에서 월 사용 한도를 걸어 두세요.</div>
      <div class="stack" style="margin-top:14px">
        ${keyRow('anthropic', 'Anthropic (Claude 글 · Claude SVG 그림)', 'sk-ant-…')}
        ${keyRow('google', 'Google AI Studio (Gemini 글 · Gemini 이미지)', 'AIza…')}
        ${keyRow('openai', 'OpenAI (GPT 글 · GPT 이미지 · GPT 낭독)', 'sk-…')}
      </div>
      </div>
      <div class="set-pane" data-pane="defaults">
      <p class="hint" style="margin-bottom:12px">새로 만드는 작품에 처음부터 들어가는 값이에요. 지금 작품은 「꾸미기」에서 바꿔요.</p>
      <div class="row two">
        <div class="field"><label for="setSeries">시리즈 이름</label><input class="input" id="setSeries" value="${esc(settings.series)}"></div>
        <div class="field"><label for="setHandle">작가 핸들</label><input class="input" id="setHandle" value="${esc(settings.handle)}"></div>
      </div>
      <div class="field" style="margin-top:12px"><label for="setFollow">팔로우 문구 (마지막 장)</label><input class="input" id="setFollow" value="${esc(settings.follow)}"></div>
      </div>
      <div class="set-pane" data-pane="prices">
      <div class="section-title" style="margin-top:0">그림 가격</div>
      <div class="row three">
        <div class="field"><label for="priceGemini">Gemini 장당 $</label><input class="input" id="priceGemini" type="number" step="0.01" min="0" value="${settings.prices.gemini}"></div>
        <div class="field"><label for="priceOpenai">GPT 장당 $</label><input class="input" id="priceOpenai" type="number" step="0.01" min="0" value="${settings.prices.openai}"></div>
        <div class="field"><label for="priceClaude">Claude SVG 장당 $</label><input class="input" id="priceClaude" type="number" step="0.01" min="0" value="${settings.prices.claude}"></div>
      </div>
      <div class="field" style="margin-top:12px"><label for="claudeTier">Claude SVG 품질</label>
        <select class="input" id="claudeTier"><option value="quick" ${settings.claudeArtTier === 'quick' ? 'selected' : ''}>빠름 (장당 몇 초)</option><option value="detailed" ${settings.claudeArtTier === 'detailed' ? 'selected' : ''}>정밀 (장당 30초 안팎)</option></select>
      </div>
      <div class="section-title">낭독 가격</div>
      <div class="row two">
        <div class="field"><label for="ttsOpenai">GPT 낭독 1,000자당 $</label><input class="input" id="ttsOpenai" type="number" step="0.005" min="0" value="${settings.ttsPrices.openai}"></div>
        <div class="field"><label for="ttsGoogle">Gemini 낭독 1,000자당 $</label><input class="input" id="ttsGoogle" type="number" step="0.005" min="0" value="${settings.ttsPrices.google}"></div>
      </div>
      <p class="hint" style="margin-top:16px">가격은 자주 바뀌어요. 각 회사 가격표를 보고 맞춰 두면 그림 그리기·낭독 전에 예상 비용을 보여 주고, 사용량에도 이 값으로 계산해요.</p>
      </div>
      <div class="set-pane" data-pane="connect">
      <div class="section-title" style="margin-top:0">공유 링크</div>
      <div class="key-row" id="shareKeyRow">
        <div class="field"><label for="shareKey">공유 열쇠 (서버의 SHARE_KEY)</label><input class="input" id="shareKey" type="password" autocomplete="off" spellcheck="false" placeholder="${settings.shareKey ? maskKey(settings.shareKey) + ' 저장됨' : 'cn-…'}"></div>
        <button class="btn primary" type="button" data-a="shareSave">확인·저장</button>
        <button class="btn" type="button" data-a="shareDel" ${settings.shareKey ? '' : 'disabled'}>지우기</button>
        <div class="state" data-state></div>
      </div>
      <div class="section-title">구글 드라이브 백업</div>
      <p class="hint" style="margin-bottom:10px">${DEFAULT_GOOGLE_CLIENT_ID
        ? `아래 「드라이브 연결」을 누르고 구글 계정에서 허용하면 끝이에요. 작품을 내 드라이브의 「${esc(FOLDER_NAME)}」 폴더에 작품마다 파일 하나로 백업하고, 다른 기기에서 이어서 열 수 있어요. 이 앱이 만든 파일만 볼 수 있어요.`
        : `작품을 내 구글 드라이브의 「${esc(FOLDER_NAME)}」 폴더에 작품마다 파일 하나로 백업하고, 다른 기기에서 이어서 열 수 있어요. 처음 한 번, 내 구글 계정으로 <b>OAuth 클라이언트 ID</b>를 만들어 아래 칸에 넣은 뒤 「드라이브 연결」을 누르면 돼요(10분쯤, 무료).`}</p>
      <div class="drive-box" id="setDriveBox"></div>
      ${DEFAULT_GOOGLE_CLIENT_ID ? `<details class="own-id" id="ownId" ${settings.googleClientId && settings.googleClientId !== DEFAULT_GOOGLE_CLIENT_ID ? 'open' : ''}>
        <summary>직접 만든 클라이언트 ID 쓰기 (선택)</summary>
        <p class="hint">보통은 필요 없어요. 내 구글 클라우드 프로젝트로 연결하고 싶을 때만 넣어요. 비워 두면 앱 기본 ID를 써요.</p>` : ''}
      <div class="field"><label for="googleClientId">${DEFAULT_GOOGLE_CLIENT_ID ? '직접 만든 클라이언트 ID (선택)' : 'Google OAuth 클라이언트 ID'}</label><input class="input" id="googleClientId" spellcheck="false" autocomplete="off" placeholder="${DEFAULT_GOOGLE_CLIENT_ID ? '비워 두면 앱 기본 ID를 써요' : '1234567890-abc….apps.googleusercontent.com'}" value="${esc(settings.googleClientId)}"><span class="state" id="gcidState">${DEFAULT_GOOGLE_CLIENT_ID && settings.googleClientId === DEFAULT_GOOGLE_CLIENT_ID ? '앱 기본 ID와 같아요. 비워 둬도 똑같이 동작해요.' : ''}</span></div>
      <details class="guide" id="driveGuide" ${settings.googleClientId || DEFAULT_GOOGLE_CLIENT_ID ? '' : 'open'}>
        <summary>${DEFAULT_GOOGLE_CLIENT_ID ? '내 클라이언트 ID 만드는 법' : '클라이언트 ID 만드는 법 (처음 한 번)'}</summary>
        <ol>
          <li><b>Google Cloud 콘솔 열기</b><span><a href="https://console.cloud.google.com/" target="_blank" rel="noopener">console.cloud.google.com</a>에 드라이브를 쓸 구글 계정으로 로그인해요. 처음이면 국가를 고르고 약관에 동의해요.</span></li>
          <li><b>프로젝트 만들기</b><span>맨 위 프로젝트 선택 상자 → 「새 프로젝트」 → 이름 <code>cardnovel</code> → 「만들기」. 다 만들어지면 위 상자에서 그 프로젝트가 선택돼 있는지 확인해요.</span></li>
          <li><b>Google Drive API 켜기</b><span>맨 위 검색창에 <code>Google Drive API</code>를 쳐서 결과를 누르고 「사용」을 눌러요. (<a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">바로 가기</a>)</span></li>
          <li><b>동의 화면 만들기</b><span>왼쪽 메뉴 「API 및 서비스 → OAuth 동의 화면」(화면에 따라 「Google 인증 플랫폼」) → 「시작하기」. 앱 이름 <code>카드소설 제작소</code>, 사용자 지원 이메일은 내 이메일 → 대상은 <b>외부</b> → 연락처 이메일 → 동의 → 「만들기」.</span></li>
          <li><b>나를 테스트 사용자로 넣기</b><span>「대상」 → 「테스트 사용자」의 「+ Add users」 → 드라이브를 쓸 구글 계정 주소 → 「저장」. 게시 상태는 「테스트」 그대로 두면 돼요. 그러면 나와 넣은 사람만 쓸 수 있어요.</span></li>
          <li><b>권한 범위 넣기</b><span>「데이터 액세스」 → 「범위 추가 또는 삭제」 → 목록에서 <code>.../auth/drive.file</code>을 체크(안 보이면 아래 칸에 붙여 넣고 「테이블에 추가」) → 「업데이트」 → 「저장」. 이 앱은 자기가 만든 파일만 볼 수 있어요.</span></li>
          <li><b>클라이언트 ID 만들기</b><span>「클라이언트」 → 「+ 클라이언트 만들기」(예전 화면: 「사용자 인증 정보 → 사용자 인증 정보 만들기 → OAuth 클라이언트 ID」). 애플리케이션 유형 <b>웹 애플리케이션</b>, 이름은 아무거나. 「승인된 자바스크립트 원본」 → 「+ URI 추가」에 이 주소를 그대로 넣어요:
            <span class="copy-line"><code id="originText">${esc(location.origin)}</code><button class="btn tiny" type="button" data-a="copyOrigin">복사</button></span>
            다른 주소(예: https://3m-novel.vercel.app)로도 쓰면 그 주소도 하나 더 넣어요. 「승인된 리디렉션 URI」는 비워 두고 「만들기」.</span></li>
          <li><b>ID 붙여 넣기</b><span>나온 창의 「클라이언트 ID」(<code>….apps.googleusercontent.com</code>으로 끝나요)를 복사해 위 칸에 붙여 넣고 「저장하고 닫기」. 「클라이언트 보안 비밀번호」는 필요 없어요. 클라이언트 ID는 비밀번호가 아니라 남에게 보여도 괜찮아요.</span></li>
          <li><b>연결하기</b><span>「보관함 → 구글 드라이브 백업 → 드라이브 연결」 → 구글 계정을 고르고 허용해요. 「Google에서 확인하지 않은 앱」 창이 뜨면 내가 만든 앱이라 괜찮아요: 「고급」 → 「카드소설 제작소(으)로 이동」 → 「계속」.</span></li>
        </ol>
        <div class="guide-help"><b>잘 안 될 때</b>
          <ul>
            <li><code>origin_mismatch</code> · <code>redirect_uri_mismatch</code> 오류: 7번의 자바스크립트 원본이 지금 주소(<code>${esc(location.origin)}</code>)와 똑같은지 확인해요. 끝에 <code>/</code>를 붙이지 않아요. 고친 뒤 반영까지 5분쯤 걸릴 수 있어요.</li>
            <li><code>access_denied</code>(403) 오류: 5번 테스트 사용자에 지금 로그인한 계정을 넣었는지 확인해요.</li>
            <li>「Google Drive API has not been used…」: 3번을 같은 프로젝트에서 했는지 확인해요.</li>
            <li>로그인 창이 안 열려요: 브라우저의 팝업 차단을 이 사이트만 풀어 주세요.</li>
            <li>연결은 한 시간쯤 이어져요. 그 뒤에는 보관함에서 「드라이브 연결」을 한 번 더 누르면 돼요.</li>
            <li>데스크톱 앱은 저장 공간이 따로라 그 앱의 설정에도 같은 ID를 넣어요. 데스크톱 앱에서 구글 로그인 창이 막히면 웹(${esc(location.origin)})에서 백업해요.</li>
          </ul>
        </div>
      </details>
      ${DEFAULT_GOOGLE_CLIENT_ID ? '</details>' : ''}
      </div>
    </div>
    <div class="toolbar" style="margin-top:16px"><span class="hint" style="margin-right:auto">앱 빌드 ${esc(BUILD)} · <a href="./about.html" target="_blank" rel="noopener">앱 소개</a> · <a href="./privacy.html" target="_blank" rel="noopener">개인정보처리방침</a> · <a href="./terms.html" target="_blank" rel="noopener">이용약관</a></span><button class="btn primary" type="button" data-a="done">저장하고 닫기</button></div>`,
  {
    size: 'mid',
    top: true, // switching tabs changes the height: keep the tabs where they are
    wire: (box, close) => {
      box.querySelector('[data-a="close"]')!.addEventListener('click', close);
      const show = (p: SettingsPane) => {
        box.querySelectorAll<HTMLButtonElement>('#setTabs button').forEach((b) => { const on = b.dataset.pane === p; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
        box.querySelectorAll<HTMLElement>('.set-pane').forEach((el) => { el.hidden = el.dataset.pane !== p; });
      };
      box.querySelectorAll<HTMLButtonElement>('#setTabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.pane as SettingsPane)));
      show(pane);
      box.querySelectorAll<HTMLElement>('.key-row[data-p]').forEach((row) => {
        const p = row.dataset.p as TextProvider;
        const input = row.querySelector<HTMLInputElement>('input')!;
        const state = row.querySelector<HTMLElement>('[data-state]')!;
        const setState = (msg: string, cls = '') => { state.textContent = msg; state.className = 'state ' + cls; };
        row.querySelector('[data-a="save"]')!.addEventListener('click', async () => {
          const key = input.value.trim();
          if (!key) { setState('키를 붙여 넣어 주세요.', 'bad'); return; }
          setState('확인하는 중…');
          try {
            const lists = await listModels(p, key);
            settings.keys[p] = key;
            modelLists[p] = lists;
            await kv.set('models.' + p, lists);
            await saveSettings(settings);
            input.value = '';
            input.placeholder = maskKey(key) + ' 저장됨';
            row.querySelector<HTMLButtonElement>('[data-a="del"]')!.disabled = false;
            setState(`확인했어요. 글 모델 ${lists.text.length}개${lists.image.length ? ` · 그림 모델 ${lists.image.length}개` : ''}`, 'ok');
            void renderTextAI(); void renderImageAI(); buildCardList();
          } catch (e) {
            setState(e instanceof AiError && e.code === 'invalid_key' ? '잘못된 키예요.' : e instanceof AiError && e.code === 'network' ? '네트워크 오류예요. 연결을 확인해 주세요.' : aiMessage(e), 'bad');
          }
        });
        row.querySelector('[data-a="del"]')!.addEventListener('click', async () => {
          settings.keys[p] = '';
          delete modelLists[p];
          await kv.set('models.' + p, null);
          await saveSettings(settings);
          input.placeholder = '';
          row.querySelector<HTMLButtonElement>('[data-a="del"]')!.disabled = true;
          setState('지웠어요.');
          void renderTextAI(); void renderImageAI();
        });
      });
      const shareRow = box.querySelector<HTMLElement>('#shareKeyRow')!;
      const shareInput = shareRow.querySelector<HTMLInputElement>('#shareKey')!;
      const shareState = (msg: string, cls = '') => { const st = shareRow.querySelector<HTMLElement>('[data-state]')!; st.textContent = msg; st.className = 'state ' + cls; };
      shareRow.querySelector('[data-a="shareSave"]')!.addEventListener('click', async () => {
        const key = shareInput.value.trim();
        if (!key) { shareState('열쇠를 붙여 넣어 주세요.', 'bad'); return; }
        shareState('확인하는 중…');
        const st = await shareStatus(key);
        if (st && !st.keyOk) { shareState(st.enabled ? '열쇠가 맞지 않아요.' : '서버에 공유 저장소가 아직 설정되지 않았어요.', 'bad'); return; }
        settings.shareKey = key;
        await saveSettings(settings);
        shareInput.value = ''; shareInput.placeholder = maskKey(key) + ' 저장됨';
        shareRow.querySelector<HTMLButtonElement>('[data-a="shareDel"]')!.disabled = false;
        shareState(st ? '확인했어요. 이제 공유 링크를 만들 수 있어요.' : '저장했어요. (지금은 서버에 닿지 않아 확인은 못 했어요)', st ? 'ok' : '');
      });
      shareRow.querySelector('[data-a="shareDel"]')!.addEventListener('click', async () => {
        settings.shareKey = ''; await saveSettings(settings);
        shareInput.placeholder = 'cn-…'; shareRow.querySelector<HTMLButtonElement>('[data-a="shareDel"]')!.disabled = true;
        shareState('지웠어요.');
      });
      // Drive: connect, back up and restore right here; a valid client ID typed above is saved and used at once
      const gcidInput = box.querySelector<HTMLInputElement>('#googleClientId')!;
      const gcidState = box.querySelector<HTMLElement>('#gcidState')!;
      const driveEl = box.querySelector<HTMLElement>('#setDriveBox')!;
      const settingsDrive: DriveDeps = { ...driveDeps, reopenLibrary: () => openSettings('connect') };
      const paintDrive = () => void renderDriveBox(driveEl, app, settingsDrive, close, { inSettings: true });
      paintDrive();
      const checkGcid = async (commit: boolean) => {
        const v = gcidInput.value.trim();
        gcidState.className = 'state';
        if (!v) gcidState.textContent = '';
        else if (!isGoogleClientId(v)) { gcidState.textContent = /GOCSPX|secret/i.test(v) ? '이건 「클라이언트 보안 비밀번호」 같아요. 「클라이언트 ID」(….apps.googleusercontent.com)를 넣어 주세요.' : '클라이언트 ID는 ….apps.googleusercontent.com 으로 끝나요.'; gcidState.className = 'state bad'; return; }
        else gcidState.textContent = DEFAULT_GOOGLE_CLIENT_ID && v === DEFAULT_GOOGLE_CLIENT_ID ? '앱 기본 ID와 같아요. 비워 둬도 똑같이 동작해요.' : commit ? '저장했어요. 이 ID로 연결해요.' : '';
        if (commit && v !== settings.googleClientId) {
          settings.googleClientId = v;
          await saveSettings(settings);
          paintDrive();
        }
      };
      gcidInput.addEventListener('input', () => void checkGcid(false));
      gcidInput.addEventListener('change', () => void checkGcid(true));
      box.querySelector('[data-a="copyOrigin"]')?.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(location.origin); toast('주소를 복사했어요.'); } catch { toast('복사가 막혔어요. 주소를 직접 골라 복사해 주세요.'); }
      });
      box.querySelector('[data-a="done"]')!.addEventListener('click', async () => {
        const v = (id: string) => (box.querySelector<HTMLInputElement>('#' + id)!.value);
        const gcid = v('googleClientId').trim();
        if (gcid && !isGoogleClientId(gcid)) {
          show('connect');
          const st = box.querySelector<HTMLElement>('#gcidState')!;
          st.textContent = /GOCSPX|secret/i.test(gcid) ? '이건 「클라이언트 보안 비밀번호」 같아요. 「클라이언트 ID」(….apps.googleusercontent.com)를 넣어 주세요.' : '클라이언트 ID는 ….apps.googleusercontent.com 으로 끝나요. 다시 복사해 주세요.';
          st.className = 'state bad';
          box.querySelector<HTMLInputElement>('#googleClientId')!.focus();
          return;
        }
        settings.googleClientId = gcid;
        settings.series = v('setSeries').trim();
        settings.handle = v('setHandle').trim();
        settings.follow = v('setFollow').trim();
        settings.prices = { gemini: Number(v('priceGemini')) || 0, openai: Number(v('priceOpenai')) || 0, claude: Number(v('priceClaude')) || 0 };
        settings.claudeArtTier = v('claudeTier') === 'detailed' ? 'detailed' : 'quick';
        settings.ttsPrices = { openai: Math.max(0, Number(v('ttsOpenai')) || 0), google: Math.max(0, Number(v('ttsGoogle')) || 0) };
        await saveSettings(settings);
        close();
        void renderImageAI();
        toast('설정을 저장했어요. 시리즈·핸들·팔로우 문구는 새 작품부터 들어가요.');
      });
    },
  });
}

/* ================= library ================= */
/** A trashed work's versions go with it, unless a work with that id is live again (loaded from Drive or a file). */
async function dropVersions(id: string): Promise<void> {
  try { if (!(await works.get(id))) await deleteAllVersions(id); } catch { /* history is a convenience */ }
}

async function openLibrary() {
  await persist(true);
  let all = await works.all();
  for (const id of await purgeTrash().catch(() => [] as string[])) void dropVersions(id);
  const pref = (() => { try { return JSON.parse(localStorage.getItem('cardnovel.lib') || '{}') as { sort?: LibSort; group?: boolean }; } catch { return {}; } })();
  let query = '', sort: LibSort = pref.sort && pref.sort in LIB_SORT_NAME ? pref.sort : 'recent', grouped = pref.group !== false, showTrash = false;
  const remember = () => { try { localStorage.setItem('cardnovel.lib', JSON.stringify({ sort, group: grouped })); } catch { /* fine */ } };
  const item = (w: Work) => `
    <div class="work ${w.id === work.id ? 'current' : ''}" data-id="${esc(w.id)}">
      ${w.thumb ? `<img alt="" src="${esc(w.thumb)}">` : '<div class="noimg">그림 없음</div>'}
      <div><b>${w.episode ? `<span class="ep">${esc(w.episode)}화</span>` : ''}${esc(w.name || workTitle(w))}</b><span>${fmtDate(w.updatedAt)} · ${w.cards.filter((c) => c.text.trim()).length}/20장 글 · ${w.cards.filter((c) => c.img || c.svg).length}장 그림${w.posts?.length ? ` · 게시 ${w.posts.length}번` : ''}</span></div>
      <div class="acts">
        ${w.id === work.id ? '<span class="hint">지금 작업</span>' : '<button class="btn small" type="button" data-a="open">열기</button>'}
        <button class="btn small" type="button" data-a="copy">사본</button>
        <button class="btn small" type="button" data-a="export">내보내기</button>
        <button class="btn small" type="button" data-a="del" ${w.id === work.id ? 'disabled title="지금 작업 중인 작품은 다른 작품을 연 뒤 지울 수 있어요"' : ''}>삭제</button>
      </div>
    </div>`;
  // the next episode follows the latest numbered one (works are in episode order, un-numbered last, newest first);
  // one-off stories share the default series, so the last work of the group can be an unrelated story
  const nextFrom = (ws: Work[]): Work => ws.filter((w) => w.episode).at(-1) ?? ws[0];
  const group = (g: { name: string; works: Work[] }) => `
    <section class="series-group">
      <div class="series-head">
        <h3>${g.name ? esc(g.name) : '시리즈 없음'}<small>${g.works.length}편</small></h3>
        ${g.name ? `<button class="btn small tonal" type="button" data-a="next" data-id="${esc(nextFrom(g.works).id)}">다음 회 만들기</button>` : ''}
      </div>
      ${g.works.map(item).join('')}
    </section>`;
  const listHTML = (): string => {
    if (!all.length) return '<div class="empty-note">아직 저장된 작품이 없어요.</div>';
    const found = filterWorks(all, query, sort);
    if (!found.length) return `<div class="empty-note">‘${esc(query)}’에 맞는 작품이 없어요.</div>`;
    if (query.trim() || !grouped) return `${query.trim() ? `<p class="hint lib-count">${found.length}편 찾았어요</p>` : ''}${found.map(item).join('')}`;
    const groups = groupBySeries(found);
    const key = (g: { name: string; works: Work[] }) => sort === 'created' ? -Math.max(...g.works.map((w) => w.createdAt || 0)) : sort === 'recent' ? -Math.max(...g.works.map((w) => w.updatedAt || 0)) : 0;
    if (sort === 'title' || sort === 'episode') groups.sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || a.name.localeCompare(b.name, 'ko'));
    else groups.sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || key(a) - key(b));
    return groups.map(group).join('');
  };
  const trashHTML = async (): Promise<string> => {
    const list = await listTrash();
    return `<div class="trash-head"><button class="btn small" type="button" data-a="back">← 보관함으로</button><span class="hint">지운 작품은 ${TRASH_DAYS}일 동안 여기 있어요.</span>${list.length ? '<button class="btn small" type="button" data-a="emptyTrash">휴지통 비우기</button>' : ''}</div>
      ${list.length ? list.map((e) => `<div class="work trashed" data-tid="${esc(e.id)}">
        ${e.thumb ? `<img alt="" src="${esc(e.thumb)}">` : '<div class="noimg">그림 없음</div>'}
        <div><b>${e.episode ? `<span class="ep">${esc(e.episode)}화</span>` : ''}${esc(e.title)}</b><span>${fmtDate(e.deletedAt)}에 지움 · ${daysLeft(e)}일 뒤 완전히 지워져요</span></div>
        <div class="acts"><button class="btn small tonal" type="button" data-a="restore">되살리기</button><button class="btn small" type="button" data-a="purge">영구 삭제</button></div>
      </div>`).join('') : '<div class="empty-note">휴지통이 비어 있어요.</div>'}`;
  };
  openModal(`
    <div class="panel-head"><h2>작품 보관함</h2>
      <div class="toolbar">
        <button class="btn small primary" type="button" data-a="new">새 작품</button>
        <button class="btn small" type="button" data-a="import">가져오기</button>
        <button class="btn icon" type="button" data-a="close" aria-label="닫기"><svg viewBox="0 0 24 24"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4l-6.3 6.3-1.4-1.4L9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z"/></svg></button>
      </div>
    </div>
    <div class="drive-box" id="driveBox"></div>
    <p class="hint" style="margin:0 0 12px">작업은 바뀔 때마다 이 기기에 자동 저장돼요. 같은 시리즈 이름끼리 묶이고, 「다음 회 만들기」는 그림체·인물 기준 그림·테마를 그대로 가져가요. <span id="storageNote"></span></p>
    <div class="lib-tools">
      <input class="input" id="libSearch" type="search" placeholder="제목·시리즈·카드 글로 찾기 (ㅁㅊ처럼 초성도 돼요)" aria-label="작품 찾기" autocomplete="off">
      <select class="input" id="libSort" aria-label="정렬">${(Object.keys(LIB_SORT_NAME) as LibSort[]).map((k) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${LIB_SORT_NAME[k]}</option>`).join('')}</select>
      <label class="chk"><input type="checkbox" id="libGroup" ${grouped ? 'checked' : ''}> 시리즈로 묶기</label>
      <button class="btn small" type="button" data-a="trash">휴지통<span id="trashCount"></span></button>
    </div>
    <div class="lib" id="libList">${listHTML()}</div>`,
  {
    size: 'wide',
    wire: (box, close) => {
      const list = box.querySelector<HTMLElement>('#libList')!;
      const tools = box.querySelector<HTMLElement>('.lib-tools')!;
      const paint = async () => {
        tools.classList.toggle('dim', showTrash);
        list.innerHTML = showTrash ? await trashHTML() : listHTML();
        const n = (await listTrash()).length;
        // the library may have closed while the trash was read (「다음 회 만들기」, opening a work)
        const count = box.querySelector('#trashCount');
        if (count) count.textContent = n ? ` ${n}` : '';
      };
      void paint();
      box.querySelector('[data-a="close"]')!.addEventListener('click', close);
      void renderDriveBox(box.querySelector<HTMLElement>('#driveBox')!, app, driveDeps, close);
      void (async () => {
        try {
          const est = await navigator.storage?.estimate?.();
          const kept = await navigator.storage?.persisted?.();
          const el = box.querySelector('#storageNote');
          if (el && est?.usage !== undefined) el.textContent = `이 기기에 ${(est.usage / 1048576).toFixed(0)}MB 사용 중${kept ? ' · 브라우저가 지우지 않게 보관 중' : ' · 저장 공간이 모자라면 브라우저가 지울 수 있으니 드라이브 백업이나 내보내기를 해 두세요'}.`;
        } catch { /* not supported */ }
      })();
      const search = box.querySelector<HTMLInputElement>('#libSearch')!;
      search.addEventListener('input', () => { query = search.value; showTrash = false; void paint(); });
      box.querySelector<HTMLSelectElement>('#libSort')!.addEventListener('change', (e) => { sort = (e.target as HTMLSelectElement).value as LibSort; remember(); void paint(); });
      box.querySelector<HTMLInputElement>('#libGroup')!.addEventListener('change', (e) => { grouped = (e.target as HTMLInputElement).checked; remember(); void paint(); });
      box.querySelector('[data-a="trash"]')!.addEventListener('click', () => { showTrash = !showTrash; void paint(); });
      box.querySelector('[data-a="new"]')!.addEventListener('click', async () => { close(); await startNewWork(); });
      box.querySelector('[data-a="import"]')!.addEventListener('click', () => { const f = $<HTMLInputElement>('libFile'); f.value = ''; f.click(); close(); });
      list.addEventListener('click', async (e) => {
        const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-a]');
        if (!b) return;
        const a = b.dataset.a!;
        if (a === 'back') { showTrash = false; void paint(); return; }
        if (a === 'emptyTrash') {
          for (const id of await purgeTrash(Date.now(), true)) void dropVersions(id);
          void paint(); toast('휴지통을 비웠어요.'); return;
        }
        if (a === 'next') { close(); void startNextEpisode(b.dataset.id!); return; }
        const tid = b.closest<HTMLElement>('[data-tid]')?.dataset.tid;
        if (tid) {
          if (a === 'restore') {
            // a work with this id may be live again (loaded from Drive or a file): keep it in the history before it is replaced
            const live = tid === work.id ? work : await works.get(tid);
            if (live) await keepVersion('restore', live);
            const w = await takeFromTrash(tid);
            if (w) {
              await works.put(w);
              if (tid === work.id) { clearTimeout(persistTimer); dirty = false; await openWork(w, false); }
              all = await works.all(); toast(`「${w.name || workTitle(w)}」을(를) 되살렸어요.`);
            }
          } else if (a === 'purge') {
            if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = '정말 지울까요?'; b.classList.add('danger'); return; }
            await dropFromTrash(tid);
            void dropVersions(tid);
          }
          void paint(); return;
        }
        const id = b.closest<HTMLElement>('.work')?.dataset.id;
        if (!id) return;
        if (a === 'open') {
          await persist(true);
          const w = await works.get(id);
          if (!w) return;
          await openWork(w);
          close();
        } else if (a === 'copy') {
          const w = id === work.id ? work : await works.get(id);
          if (!w) return;
          // the posts stay with the work that was posted: a copy carrying them would count every number twice
          const { posts: _posts, ...rest } = JSON.parse(JSON.stringify(w)) as Work;
          const copy: Work = { ...rest, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: `${w.name || workTitle(w)} · 사본 ${fmtDate(Date.now())}`, createdAt: Date.now(), updatedAt: Date.now() };
          await works.put(copy);
          all = await works.all(); void paint();
          toast('사본을 만들었어요.');
        } else if (a === 'export') {
          const w = id === work.id ? work : await works.get(id);
          if (!w) return;
          download(new Blob([JSON.stringify({ app: 'cardnovel', version: 1, work: w })], { type: 'application/json' }), `${fileBase(w)}.cardnovel.json`);
        } else if (a === 'del') {
          if (id === work.id) return;
          const w = await works.get(id);
          if (!w) return;
          await moveToTrash(w);
          await works.del(id);
          all = all.filter((x) => x.id !== id);
          void paint();
          toast(`「${w.name || workTitle(w)}」을(를) 휴지통으로 옮겼어요.`, 6500, { label: '되살리기', run: async () => {
            const back = await takeFromTrash(id);
            if (!back) return;
            await works.put(back);
            all = await works.all();
            if (box.isConnected) void paint();
            toast('되살렸어요.');
          } });
        }
      });
    },
  });
}

/** Nothing written or drawn yet: a fresh work that can be dropped without losing anything. */
const isBlank = (w: Work) => !w.source.text.trim() && w.cards.every((c) => !c.text.trim() && !c.title.trim() && !c.img && !c.svg);

/** Saves this work (it stays in the library) and opens an empty one, with a way back to the one just left. */
async function startNewWork() {
  // on a phone the keyboard would jump up: only a computer puts the cursor in the story box
  const focusStory = () => { if (matchMedia('(min-width: 761px)').matches) $('story').focus(); };
  if (isBlank(work)) { setTab('story'); focusStory(); toast('이미 새 작품이에요. 이야기를 넣어 시작하세요.'); return; }
  await persist(true);
  await keepVersion('leave');
  const left = work.id, leftTitle = work.cards[0].title.trim();
  await switchTo(newWork(defaults()));
  lastTimedVersion = Date.now();
  current = 0; undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true;
  save(); renderAllUI(); setTab('story');
  focusStory();
  toast(`새 작품을 시작했어요. ${leftTitle ? `「${leftTitle}」은(는)` : '방금 작품은'} 보관함에 저장돼 있어요.`, 7000, { label: '방금 작품 열기', run: () => void backToWork(left) });
}
/** From the 「새 작품」 notice: back to the work just left; the new one goes away if nothing was written in it. */
async function backToWork(id: string) {
  const back = await works.get(id);
  if (!back) { toast('보관함에서 찾지 못했어요.'); return; }
  if (isBlank(work)) { clearTimeout(persistTimer); dirty = false; await works.del(work.id); } else await persist(true);
  await openWork(back, false);
  toast(`${back.cards[0].title.trim() ? `「${back.cards[0].title.trim()}」` : '방금 작품'}(으)로 돌아왔어요.`);
}
/** 「이 시리즈 다음 회」 at the end of 내보내기 only when the work is in a series. */
const renderNextWork = () => { $('btnNextEpisodeEx').hidden = !seriesName(work); $('nextWorkRow').classList.toggle('one', !seriesName(work)); };

/* ================= quick run (Ctrl/⌘+K) ================= */
function paletteCommands(): Command[] {
  const click = (id: string, tab?: Tab) => () => { if (tab) setTab(tab); document.getElementById(id)?.click(); };
  const cmds: Command[] = [
    { id: 'step:story', group: '단계', title: '이야기로 가기', keywords: '원고 줄거리 입력 1', run: () => setTab('story') },
    { id: 'step:cards', group: '단계', title: '카드 편집으로 가기', keywords: '카드 2', run: () => setTab('cards') },
    { id: 'step:review', group: '단계', title: '다듬기로 가기 (평가 · 교정)', keywords: '다듬기 평가 교정 3', run: () => setTab('review') },
    { id: 'step:look', group: '단계', title: '꾸미기로 가기', keywords: '테마 비율 서체 워터마크', run: () => setTab('look') },
    { id: 'step:export', group: '단계', title: '내보내기로 가기', keywords: '저장 공유 올리기', run: () => setTab('export') },
    { id: 'compose', group: '만들기', title: '카드로 만들기', keywords: '구성 생성', run: click('btnCompose', 'story') },
    { id: 'artAll', group: '만들기', title: '모든 그림 그리기', keywords: '그림 이미지', run: click('btnArtAll', 'cards') },
    { id: 'review', group: '다듬기', title: 'AI 평가 받기', keywords: '점수 리뷰', run: click('btnReview', 'review') },
    { id: 'proof', group: '다듬기', title: '일괄 교정하기', keywords: '맞춤법 띄어쓰기 문장부호 교정', run: click('btnProof', 'review') },
    { id: 'undo', group: '다듬기', title: '되돌리기', hint: 'Ctrl+Z', run: () => undo() },
    { id: 'versions', group: '다듬기', title: '버전 기록', keywords: '히스토리 복원', run: click('btnVersions') },
    { id: 'designAll', group: '다듬기', title: designAll ? '디자인 칸 모두 접기' : '디자인 칸 모두 펼치기', keywords: '배치 글자 크기 위치', run: () => { setTab('cards'); click('designAll')(); } },
    { id: 'check', group: '올리기', title: '게시 전 점검', keywords: '확인 체크', run: () => { setTab('export'); const d = document.querySelector<HTMLDetailsElement>('#precheckBox details'); if (d) d.open = true; } },
    { id: 'caption', group: '올리기', title: '캡션 · 해시태그', keywords: '게시글 태그', run: () => openCaptionHelper() },
    { id: 'copyCaption', group: '올리기', title: '캡션 복사', run: () => void copyCaption() },
    { id: 'zip', group: '올리기', title: '전체 ZIP 저장', keywords: '다운로드 20장', run: () => void saveAll() },
    { id: 'saveOne', group: '올리기', title: '이 카드만 저장', run: () => void saveOne() },
    { id: 'share', group: '올리기', title: '인스타로 공유 (20장)', run: () => void share() },
    { id: 'insta', group: '올리기', title: '인스타 미리보기', run: click('btnInsta') },
    { id: 'reels', group: '올리기', title: '릴스 영상 만들기', keywords: '영상 동영상 낭독', run: click('btnReels') },
    { id: 'shareLink', group: '올리기', title: '공유 링크 만들기', run: click('btnShareLink') },
    { id: 'posts', group: '올리기', title: '게시 기록 · 성과', keywords: '좋아요 저장 참여율 통계', run: click('btnPosts') },
    { id: 'library', group: '작품', title: '보관함 열기', keywords: '작품 목록 휴지통', run: () => void openLibrary() },
    { id: 'new', group: '작품', title: '새 작품 시작', run: () => void startNewWork() },
    { id: 'next', group: '작품', title: '이 시리즈 다음 회 만들기', run: click('btnNextEpisode') },
    { id: 'bible', group: '작품', title: '설정집', keywords: '인물 장소 시리즈', run: click('btnBible') },
    { id: 'settings', group: '설정', title: '설정: AI 키', keywords: 'api key', run: () => openSettings('keys') },
    { id: 'settings:defaults', group: '설정', title: '설정: 새 작품 기본값', keywords: '핸들 팔로우', run: () => openSettings('defaults') },
    { id: 'settings:prices', group: '설정', title: '설정: 가격 · 품질', run: () => openSettings('prices') },
    { id: 'settings:connect', group: '설정', title: '설정: 연결 (공유 링크 · 드라이브)', keywords: '구글 드라이브', run: () => openSettings('connect') },
    { id: 'usage', group: '설정', title: '사용량 · 비용', keywords: '돈 요금', run: click('btnUsage') },
  ];
  for (const k of Object.keys(THEMES) as ThemeKey[]) cmds.push({ id: 'theme:' + k, group: '꾸미기', title: `테마: ${THEMES[k].name}`, run: () => { setTab('look'); document.querySelector<HTMLElement>(`#themes [data-k="${k}"]`)?.click(); } });
  for (const r of ['1:1', '4:5', '3:4', '9:16']) cmds.push({ id: 'ratio:' + r, group: '꾸미기', title: `비율: ${r}`, run: () => { setTab('look'); document.querySelector<HTMLElement>(`#ratioSeg [data-v="${r}"]`)?.click(); } });
  work.cards.forEach((c, i) => {
    const words = stripMarks(c.kind === 'cover' ? `${c.title} — ${c.text}` : c.text).replace(/\s+/g, ' ').trim();
    cmds.push({ id: `card:${i}`, group: '카드', title: `${String(i + 1).padStart(2, '0')}${c.kind === 'cover' ? ' 표지' : c.kind === 'outro' ? ' 마지막 장' : ''} ${words.slice(0, 40) || '(비어 있음)'}`, keywords: `${i + 1}번 카드`, run: () => goCard(i, true) });
  });
  return cmds;
}

async function openWork(w: Work, leaveVersion = true) {
  if (leaveVersion && work && w.id !== work.id) await keepVersion('leave');
  lastTimedVersion = Date.now();
  await adoptBible(w);
  await switchTo(normalizeWork(w, defaults()));
  current = 0; undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true;
  await kv.set('currentId', work.id);
  renderAllUI();
  // a work opened is live (loaded from Drive, for example): an old trash entry with its id must not wipe its versions or overwrite it
  await dropFromTrash(work.id).catch(() => undefined);
}

async function importFile(file: File) {
  try {
    const data = JSON.parse(await file.text());
    const w = data?.work ?? data;
    if (!w || !Array.isArray(w.cards)) throw new Error('not a work');
    await persist(true);
    await keepVersion('leave');
    const existing = w.id ? await works.get(w.id) : null;
    if (existing) await keepVersion('drive', existing);
    const next = normalizeWork({ ...w, id: w.id || undefined }, defaults());
    if (!w.id) next.id = Date.now().toString(36);
    await switchTo(next);
    lastTimedVersion = Date.now();
    // the steps kept so far were for the work left: they would empty this one
    current = 0; undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true;
    save(); renderAllUI();
    // a work put back from a file is live again: once it is stored, an old trash entry of it must not wipe its versions or overwrite it
    await app.flush();
    await dropFromTrash(work.id).catch(() => undefined);
    toast('작품을 가져왔어요.');
  } catch {
    toast('카드소설 제작소에서 내보낸 파일이 아니에요.');
  }
}

/* ================= export ================= */
const exportFmt = (): ImgFormat => ($<HTMLSelectElement>('exportFmt').value === 'jpg' ? 'jpg' : 'png');

function openCaptionHelper() { openCaption(app); }

async function copyCaption(silent = false) {
  try {
    await navigator.clipboard.writeText(captionText(work));
    if (!silent) toast('캡션을 복사했어요. 게시글에 붙여 넣으세요.');
    return true;
  } catch {
    if (!silent) toast('복사가 막혔어요. 표지 제목과 훅을 직접 옮겨 적어 주세요.');
    return false;
  }
}

async function saveAll() {
  if (!(await okToPost(app, '저장'))) return;
  const btn = $<HTMLButtonElement>('btnSaveAll');
  btn.disabled = true;
  try {
    const blob = await zipAll(work, exportFmt(), (n) => { btn.textContent = `만드는 중 ${n}/20`; });
    download(blob, `${fileBase(work)}_20장.zip`);
    toast('20장을 ZIP으로 저장했어요.');
  } catch { toast('저장하지 못했어요. 다시 시도해 주세요.'); } finally { btn.disabled = false; btn.textContent = '전체 ZIP 저장'; }
}

async function saveOne() {
  try { download(await renderToBlob(work, current, exportFmt()), cardFileName(work, current, exportFmt())); toast(`${current + 1}번 카드를 저장했어요.`); } catch { toast('저장하지 못했어요.'); }
}

async function share() {
  if (!(await okToPost(app, '공유'))) return;
  const btn = $<HTMLButtonElement>('btnShare');
  btn.disabled = true;
  try {
    const files = await renderAllFiles(work, 'jpg', (n) => { btn.textContent = `준비 중 ${n}/20`; });
    const copied = await copyCaption(true);
    const r = await shareCards(files, captionText(work));
    if (r === 'shared') toast(copied ? '공유했어요. 캡션은 복사돼 있으니 게시글에 붙여 넣으세요.' : '공유했어요.');
    else if (r === 'unsupported') toast('이 브라우저는 파일 공유를 지원하지 않아요. 「전체 ZIP 저장」 후 인스타 앱에서 올려 주세요.', 5000);
  } catch { toast('공유하지 못했어요.'); } finally { btn.disabled = false; btn.textContent = '인스타로 공유 (20장)'; }
}

/* ================= wiring ================= */
function wire() {
  $('btnLibrary').addEventListener('click', () => void openLibrary());
  $('btnNewWork').addEventListener('click', () => void startNewWork());
  $('btnNewWorkEx').addEventListener('click', () => void startNewWork());
  $('btnNextEpisodeEx').addEventListener('click', () => void startNextEpisode(work.id));
  $('btnUsage').addEventListener('click', () => void openUsage(app));
  $('btnSettings').addEventListener('click', () => openSettings());
  $('btnCaption').addEventListener('click', () => void copyCaption());
  $('btnSaveAll').addEventListener('click', () => void saveAll());
  $('btnSaveOne').addEventListener('click', () => void saveOne());
  $('btnShare').addEventListener('click', () => void share());
  $('btnInsta').addEventListener('click', () => void openInstaPreview(app));
  // the video encoder is loaded only when it is used
  $('btnReels').addEventListener('click', () => void import('./ui/reels').then((m) => m.openReels(app)).catch((e) => {
    if (isStaleChunkError(e) && online()) newVersionReady(app, 'missing');
    else toast('영상 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
  }));
  $('btnPosts').addEventListener('click', () => void import('./ui/posts').then((m) => m.openPosts(app)).catch((e) => {
    if (isStaleChunkError(e) && online()) newVersionReady(app, 'missing');
    else toast('게시 기록을 불러오지 못했어요.');
  }));
  $('btnShareLink').addEventListener('click', () => void makeShareLink(app, shareDeps, $<HTMLButtonElement>('btnShareLink')));
  $('btnShareList').addEventListener('click', () => void openShareList(app, shareDeps));
  $('btnUndo').addEventListener('click', undo);
  $('btnVersions').addEventListener('click', () => void openVersions(app, versionDeps));
  document.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement)?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const dialog = !$('modal').hidden;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      // the browser's "save page" would save the app itself: save the work instead
      e.preventDefault();
      void app.flush().then(() => toast('저장했어요.'));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      // a dialog with unsaved work (설정집) asks first; the quick run opens once it is closed
      if (!document.getElementById('palInput')) void dismissModal().then(() => { if ($('modal').hidden) openPalette(paletteCommands); });
      return;
    }
    if (dialog) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !typing) { e.preventDefault(); undo(); }
    if (!typing && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      select((current + (e.key === 'ArrowRight' ? 1 : TOTAL_CARDS - 1)) % TOTAL_CARDS);
    }
  });

  // story
  $('story').addEventListener('input', () => { work.source.text = $<HTMLTextAreaElement>('story').value; updateModeHint(); save(); });
  document.querySelectorAll<HTMLButtonElement>('#modeSeg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.v as InputMode)));
  $('outroKind').addEventListener('change', () => void changeOutroKind($<HTMLSelectElement>('outroKind').value as OutroKind));
  $('btnCompose').addEventListener('click', () => void runCompose());
  $('btnComposeStop').addEventListener('click', () => composeCtl?.abort());
  $('btnExample').addEventListener('click', () => {
    openModal(`<h2>나눈 원고 형식</h2><p class="hint" style="margin:8px 0 12px">머리글 한 줄로 카드를 나눕니다. 표지의 첫 줄은 제목, 둘째 줄은 훅이 돼요. 본문이 18장이 아니면 합치거나 나눌 곳을 먼저 보여 줘요.</p><pre class="format-note" style="white-space:pre-wrap;margin:0 0 16px">${esc(SAMPLE_SPLIT)}</pre><div class="toolbar"><button class="btn" type="button" data-a="close">닫기</button><button class="btn primary" type="button" data-a="use">이 형식으로 시작</button></div>`, {
      size: 'mid',
      wire: (box, close) => {
        box.querySelector('[data-a="close"]')!.addEventListener('click', close);
        box.querySelector('[data-a="use"]')!.addEventListener('click', () => {
          const ta = $<HTMLTextAreaElement>('story');
          if (!ta.value.trim()) { ta.value = SAMPLE_SPLIT; work.source.text = SAMPLE_SPLIT; setMode('split'); }
          close(); ta.focus();
        });
      },
    });
  });
  $('textProvider').addEventListener('change', () => {
    const p = $<HTMLSelectElement>('textProvider').value as TextProvider;
    work.textAI = { provider: p, model: settings.models[p] || '' };
    settings.textAI = { ...work.textAI };
    void saveSettings(settings); save(); void renderTextAI();
  });
  $('textModel').addEventListener('change', () => {
    const m = $<HTMLSelectElement>('textModel').value;
    work.textAI.model = m;
    settings.models[work.textAI.provider] = m;
    settings.textAI = { ...work.textAI };
    void saveSettings(settings); save();
  });

  // style
  $('stylePreset').addEventListener('change', () => {
    const v = $<HTMLSelectElement>('stylePreset').value;
    if (!v) return;
    const { characters: keepChars, charactersByWriter: keepBy, refImage: keepRef, world: keepWorld, directedFor: keepDirected } = work.style;
    // the people's looks without a look's own note (어두운 밤 미스터리: silhouettes only), which goes with that look
    const looks = STYLE_PRESETS.reduce((t, p) => (p.characters ? t.replace(p.characters, '') : t), keepChars ?? '').trim();
    work.style = presetStyle(v);
    // the people, the place and the direction stay when only the look changes (the words did not change)
    work.style.world = keepWorld;
    if (keepDirected) work.style.directedFor = keepDirected;
    // the new look's note first, so it reads as a note for everyone and not as part of the last person's look
    if (looks) { work.style.characters = [work.style.characters, looks].filter(Boolean).join('\n'); work.style.charactersByWriter = keepBy; }
    if (keepRef) work.style.refImage = keepRef;
    save(); renderStyle();
    toast(`그림체를 ‘${work.style.name}’(으)로 바꿨어요. 새로 그리는 그림부터 적용돼요.`);
  });
  $('stylePrompt').addEventListener('input', () => { work.style.prompt = $<HTMLTextAreaElement>('stylePrompt').value; if (work.style.preset !== 'ai') work.style.preset = 'custom'; save(); });
  // typed by the writer: 연출 정리 keeps it
  // typed by the writer: 연출 정리 keeps it; emptied: the looks are the AI's to write again
  $('styleChars').addEventListener('input', () => { work.style.characters = $<HTMLTextAreaElement>('styleChars').value; work.style.charactersByWriter = !!work.style.characters.trim(); save(); });
  $('btnDirect').addEventListener('click', () => void runDirect().catch(() => undefined));
  $('styleWorld').addEventListener('input', () => { work.style.world = $<HTMLInputElement>('styleWorld').value; save(); });
  $('btnRefAI').addEventListener('click', () => void makeRefSheet());
  $('btnRefUpload').addEventListener('click', () => { uploadTarget = -1; const fi = $<HTMLInputElement>('fileInput'); fi.value = ''; fi.click(); });
  $('btnRefCover').addEventListener('click', () => { if (work.cards[0].img) { work.style.refImage = work.cards[0].img; save(); renderRefBox(); toast('표지 그림을 인물 기준 그림으로 썼어요.'); } });
  $('btnRefClear').addEventListener('click', () => { delete work.style.refImage; save(); renderRefBox(); });

  // pictures
  $('imageProvider').addEventListener('change', () => {
    const p = $<HTMLSelectElement>('imageProvider').value as ImageProvider;
    const remembered = p === 'gemini' ? settings.models.geminiImage : p === 'openai' ? settings.models.openaiImage : p === 'claude' ? settings.models.anthropic : '';
    work.imageAI = { provider: p, model: remembered };
    settings.imageAI = { ...work.imageAI };
    void saveSettings(settings); save(); void renderImageAI(); buildCardList(); renderRefBox(); scheduleRender();
  });
  $('imageModel').addEventListener('change', () => {
    const m = $<HTMLSelectElement>('imageModel').value;
    work.imageAI.model = m;
    const p = work.imageAI.provider;
    if (p === 'gemini') settings.models.geminiImage = m; else if (p === 'openai') settings.models.openaiImage = m;
    settings.imageAI = { ...work.imageAI };
    void saveSettings(settings); save();
  });
  $('btnArtAll').addEventListener('click', () => void drawAll());
  $('btnGeminiApp').addEventListener('click', () => openGeminiHelper(app, geminiDeps));
  document.addEventListener('paste', onPastePicture);
  $('btnArtStop').addEventListener('click', () => artCtl?.abort());
  $('fileInput').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void onUpload(f); });
  $('libFile').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void importFile(f); });
  wireCardList();
  wireReview(app);
  wireProof(app);
  wireFinishBox(app, finishDeps);

  // look
  $('ratioSeg').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-v]');
    if (!b) return;
    work.ratio = b.dataset.v as RatioKey;
    save(); renderLook(); buildCardList(); scheduleRender();
  });
  $('themes').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-k], button[data-c]');
    if (!b) return;
    if (b.dataset.k) {
      work.theme = b.dataset.k as ThemeKey;
      delete work.customTheme;
    } else {
      const t = settings.customThemes.find((x) => x.id === b.dataset.c) ?? (work.customTheme?.id === b.dataset.c ? work.customTheme : undefined);
      if (!t) return;
      work.theme = 'custom';
      work.customTheme = { ...t, bg: [...t.bg] as [string, string] };
    }
    save(); renderLook(); scheduleRender();
  });
  $('btnThemeNew').addEventListener('click', () => openThemeEditor(app));
  $('btnThemeEdit').addEventListener('click', () => openThemeEditor(app, work.customTheme?.id));
  $('brandOn').addEventListener('change', () => setBrandOn(app, $<HTMLInputElement>('brandOn').checked));
  $('btnBrand').addEventListener('click', () => openBrandEditor(app));
  $('font').addEventListener('change', () => { work.font = $<HTMLSelectElement>('font').value; save(); scheduleRender(); });
  $('episode').addEventListener('input', () => {
    const n = parseInt($<HTMLInputElement>('episode').value, 10);
    if (n >= 1 && n <= 999) work.episode = n; else delete work.episode;
    save(); scheduleRender();
  });
  $('btnNextEpisode').addEventListener('click', () => void startNextEpisode(work.id));
  $('btnBible').addEventListener('click', () => void openBible(app));
  for (const f of ['series', 'handle', 'follow'] as const) {
    $(f).addEventListener('input', () => { work[f] = $<HTMLInputElement>(f).value; save(); renderStoryPanel(); refreshRow(TOTAL_CARDS - 1); renderNextWork(); scheduleRender(); });
  }

  // preview
  $('btnPrev').addEventListener('click', () => select((current + TOTAL_CARDS - 1) % TOTAL_CARDS));
  $('btnNext').addEventListener('click', () => select((current + 1) % TOTAL_CARDS));

  // online state
  const net = () => { $('offlinePill').hidden = online(); buildCardList(); renderReview(app); renderProof(app); void renderImageAI(); scheduleRender(); };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);

  wireSplitter();
  wireMobile(app);
  wireSteps();
  restoreTabs(work.cards.some((c) => c.kind === 'body' && c.text.trim()));
  onTabChange((t) => { if (t === 'export') renderPrecheck(app); if (t === 'cards') paintMini(); });
  wireThumbDrag();
  stage().addEventListener('click', () => goCard(current, true));
  const da = $<HTMLInputElement>('designAll');
  da.checked = designAll;
  da.addEventListener('change', () => {
    designAll = da.checked; designOpen.clear();
    try { localStorage.setItem('cardnovel.designAll', designAll ? '1' : '0'); } catch { /* fine */ }
    work.cards.forEach((_, i) => refreshRow(i));
  });
  $('btnCaptionHelp').addEventListener('click', () => openCaptionHelper());
  $('btnPalette').addEventListener('click', () => openPalette(paletteCommands));
}

function wireSplitter() {
  const sp = $('splitter');
  let dragging = false;
  void kv.get<number>('rightw', 0).then((w) => { if (w >= 320 && w <= 760) document.documentElement.style.setProperty('--right-w', w + 'px'); });
  sp.addEventListener('pointerdown', (e) => { dragging = true; sp.classList.add('drag'); sp.setPointerCapture(e.pointerId); });
  sp.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const w = Math.max(320, Math.min(760, window.innerWidth - e.clientX - 16));
    document.documentElement.style.setProperty('--right-w', w + 'px');
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    sp.classList.remove('drag');
    void kv.set('rightw', parseInt(getComputedStyle(document.documentElement).getPropertyValue('--right-w'), 10) || 440);
  };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
  sp.addEventListener('dblclick', () => { document.documentElement.style.setProperty('--right-w', '440px'); void kv.set('rightw', 0); });
}

/* ================= Canva ================= */
const channel: BroadcastChannel | null = 'BroadcastChannel' in window ? new BroadcastChannel('cardnovel') : null;
interface CanvaImageMsg { type: 'canva-image'; workId: string; cardId: string; img: string }
interface CanvaFinishedMsg { type: 'canva-finished'; workId: string; finished: NonNullable<Work['finished']> }
const broadcast = (m: CanvaImageMsg | CanvaFinishedMsg) => { try { channel?.postMessage(m); } catch { /* another tab is optional */ } };

async function renderCanvaStatus() {
  const st = $('artStatus');
  setStatus(st, 'Canva 연결을 확인하는 중…', 'busy');
  const connected = await canvaStatus();
  const p = work.imageAI.provider;
  if (!usesCanva(p)) return;
  st.className = 'status';
  $<HTMLButtonElement>('btnArtAll').disabled = p !== 'canvaai' || !connected || !online() || !!artCtl;
  if (connected === null) { st.textContent = CANVA_MESSAGES.unavailable; return; }
  if (connected) {
    st.innerHTML = (p === 'canvaai'
      ? `Canva에 연결됐어요. 「모든 그림 그리기」나 카드의 「AI 그림」을 누르면 Canva AI가 그려요. ${canvaUsageHTML()}`
      : 'Canva에 연결됐어요. 카드마다 「Canva에서 그리기」를 누르세요.') + ' <button class="btn tiny" type="button" id="btnCanvaLogout">연결 끊기</button>';
    $('btnCanvaLogout').addEventListener('click', async () => { await canvaLogout().catch(() => undefined); void renderCanvaStatus(); });
  } else {
    st.innerHTML = `${p === 'canvaai' ? 'Canva AI로 그리려면 먼저 Canva를 연결해 주세요.' : 'Canva로 그리려면 먼저 연결해 주세요.'} <button class="btn tiny primary" type="button" id="btnCanvaLogin">Canva 연결하기</button>`;
    $('btnCanvaLogin').addEventListener('click', () => void goCanvaLogin());
  }
}

/** Saves first: the sign-in leaves the app page and comes back to it. */
async function goCanvaLogin() {
  clearTimeout(persistTimer);
  dirty = true;
  await persist(true);
  canvaLogin();
}

async function openInCanva(i: number) {
  // the work and card it is for: the card can be moved, or another work opened, while the design is made
  const w0 = work, card = w0.cards[i];
  // open the tab now, while the click still counts, so the browser does not block it as a pop-up
  const tab = window.open('', '_blank');
  try { tab?.document.write('<p style="font:16px sans-serif;padding:24px">Canva 디자인을 준비하는 중…</p>'); } catch { /* cosmetic */ }
  const st = $('artStatus');
  artBusy.add(card.id);
  refreshRow(i);
  setStatus(st, `${i + 1}번 카드를 Canva로 보내는 중…`, 'busy');
  try {
    const w = W;
    const h = artHeight(w0, card);
    const src = srcOf(card);
    const image = src ? await pictureForCanva(src, w, h, card.imgPos) : undefined;
    const r = await createDesign({ width: w, height: h, title: `${workTitle(w0)} ${String(i + 1).padStart(2, '0')}`, image, state: canvaState(w0.id, card.id) });
    await changeCards(w0, (find) => { const c = find(card.id); if (c) c.canvaDesignId = r.designId; });
    if (tab && !tab.closed) tab.location.href = r.editUrl; else window.open(r.editUrl, '_blank');
    if (work.id === w0.id) setStatus(st, `${work.cards.findIndex((c) => c.id === card.id) + 1}번 카드가 Canva 새 탭에서 열렸어요. 다 그리면 Canva 왼쪽 위의 돌아가기(Return) 버튼을 누르세요.`);
  } catch (e) {
    tab?.close();
    if (e instanceof CanvaError && e.code === 'not_connected') {
      setStatus(st, 'Canva 연결이 필요해요. 연결 화면으로 이동해요…');
      await goCanvaLogin();
      return;
    }
    if (work.id === w0.id) setStatus(st, canvaMessage(e), 'error');
  } finally {
    artBusy.delete(card.id);
    refreshCardRow(w0, card.id);
  }
}

async function importFromCanva(i: number, designId: string) {
  // the work and card it is for: the card can be moved, or another work opened, while the picture is exported
  const w0 = work, card = w0.cards[i];
  const st = $('artStatus');
  artBusy.add(card.id);
  refreshRow(i);
  setStatus(st, `${i + 1}번 카드 그림을 Canva에서 가져오는 중…`, 'busy');
  try {
    const url = await exportDesign(designId);
    const img = await shrinkImage(url);
    const here = await changeWork(w0, (t) => {
      const c = t.cards.find((k) => k.id === card.id);
      if (!c) return;
      delete c.svg;
      c.img = img;
      c.imgSource = 'canva';
      c.imgPos = 'center';
      c.canvaDesignId = designId;
    });
    broadcast({ type: 'canva-image', workId: w0.id, cardId: card.id, img });
    if (here) {
      const n = work.cards.findIndex((c) => c.id === card.id) + 1;
      setStatus(st, `${n}번 카드에 Canva 그림을 넣었어요.`);
      toast(`${n}번 카드에 Canva 그림을 넣었어요.`);
    }
  } catch (e) {
    if (e instanceof CanvaError && e.code === 'not_connected') { setStatus(st, 'Canva 연결이 필요해요. 연결 화면으로 이동해요…'); await goCanvaLogin(); return; }
    if (work.id === w0.id) setStatus(st, canvaMessage(e), 'error');
  } finally {
    artBusy.delete(card.id);
    refreshCardRow(w0, card.id);
    scheduleRender();
  }
}

/** Another tab (the one Canva returned to) put a picture into a card of this work. */
channel?.addEventListener('message', (e: MessageEvent<CanvaImageMsg>) => {
  const m = e.data;
  if (m?.type !== 'canva-image' || m.workId !== work.id) return;
  const i = work.cards.findIndex((c) => c.id === m.cardId);
  if (i < 0) return;
  const c = work.cards[i];
  delete c.svg;
  c.img = m.img;
  c.imgSource = 'canva';
  c.imgPos = 'center';
  save(); refreshRow(i); scheduleRender();
  toast(`${i + 1}번 카드에 Canva 그림이 들어왔어요.`);
});
/** Another window (the one Canva's Return opened) brought back this work's 마감본: without it, this window's next save
 *  would write its older copy over the stored pages. */
channel?.addEventListener('message', (e: MessageEvent<CanvaFinishedMsg>) => {
  const m = e.data;
  if (m?.type !== 'canva-finished' || m.workId !== work.id) return;
  work.finished = m.finished;
  save(); renderFinishBox(app); finishDeps.refreshAll();
  toast('다른 창에서 가져온 Canva 마감본이 들어왔어요.');
});

/** Landing back from Canva: after sign-in (?canva=connected), or from the editor's Return button (?canva=return). */
async function handleCanvaLanding() {
  const url = new URL(location.href);
  const l = readLanding(url);
  if (!l) return;
  history.replaceState(null, '', url.pathname);
  if (l.kind === 'connected') {
    if (!usesCanva(work.imageAI.provider)) { work.imageAI = { provider: 'canva', model: '' }; save(); void renderImageAI(); buildCardList(); }
    // make sure the browser really kept the sign-in before saying so
    if ((await canvaStatus()) === false) {
      toast('Canva 로그인은 됐는데 이 브라우저에 연결 정보가 저장되지 않았어요. 이 사이트의 쿠키 차단을 풀고 「Canva 연결하기」를 다시 눌러 주세요.', 9000);
      return;
    }
    toast(work.imageAI.provider === 'canvaai' ? 'Canva에 연결했어요. 「모든 그림 그리기」를 누르면 Canva AI가 그려요.' : 'Canva에 연결했어요. 카드의 「Canva에서 그리기」를 눌러 주세요.', 5000);
    return;
  }
  if (l.kind === 'error') {
    toast(l.reason === 'return' ? 'Canva에서 돌아온 정보를 확인하지 못했어요. 카드의 「Canva에서 가져오기」를 눌러 주세요.' : `Canva 연결에 실패했어요 (${l.reason || '알 수 없음'}).`, 6000);
    return;
  }
  const target = parseCanvaState(l.state || '');
  if (target && target.workId !== work.id) {
    const other = await works.get(target.workId);
    if (other) { work = normalizeWork(other, defaults()); current = 0; undoStack.length = 0; $<HTMLButtonElement>('btnUndo').disabled = true; await kv.set('currentId', work.id); renderAllUI(); }
  }
  if (target?.cardId === 'finish' && l.design) {
    // the pages belong only to the work that was sent; this browser may not have it (another browser, the Home-Screen app, the trash)
    if (target.workId !== work.id) { toast('Canva 마감본의 작품이 이 브라우저에 없어요. 그 작품을 Canva로 보낸 브라우저에서 「마감본 가져오기」를 눌러 주세요.', 7000); return; }
    $('finishBox').scrollIntoView({ block: 'center' });
    await pullFinished(app, finishDeps, l.design);
    return;
  }
  let i = target ? work.cards.findIndex((c) => c.id === target.cardId) : -1;
  if (i < 0 && l.design) i = work.cards.findIndex((c) => c.canvaDesignId === l.design);
  if (i < 0 || !l.design) { toast('Canva 그림이 어느 카드 것인지 찾지 못했어요.'); return; }
  select(i);
  $('cardList').querySelector<HTMLElement>(`.card-row[data-i="${i}"]`)?.scrollIntoView({ block: 'center' });
  await importFromCanva(i, l.design);
}

/* ================= safety nets ================= */
function wireSafety() {
  // an unexpected error should not look like lost work
  let last = 0;
  const report = (msg: string) => {
    if (/ResizeObserver|AbortError|cancelled|Script error/i.test(msg)) return;
    console.error(msg);
    if (Date.now() - last < 10_000) return;
    last = Date.now();
    toast('잠깐 문제가 생겼어요. 작업은 저장돼 있어요. 계속되면 새로고침해 주세요.', 5000);
  };
  window.addEventListener('error', (e) => report(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => report(String((e.reason as Error)?.message || e.reason)));
  // web fonts arriving after the first drawing: draw the thumbnails again with them
  document.fonts?.addEventListener?.('loadingdone', () => { thumbSigs.length = 0; scheduleRender(); });
}

/** Asks the browser to keep this site's data (works live only here until backed up); once, after real work exists. */
async function keepStorage() {
  try {
    if (!navigator.storage?.persist || (await navigator.storage.persisted())) return;
    if (await kv.get<boolean>('storage.asked', false)) return;
    await kv.set('storage.asked', true);
    await navigator.storage.persist();
  } catch { /* not supported */ }
}

/* ================= start ================= */
async function start() {
  settings = await loadSettings();
  const id = await kv.get<string | null>('currentId', null);
  const saved = id ? await works.get(id) : null;
  work = saved ? normalizeWork(saved, defaults()) : newWork(defaults());
  if (!saved) await works.put(work);
  wire();
  wireSafety();
  onUsage((u) => void onUsageEvent(app, u));
  void renderUsagePill(app);
  $('offlinePill').hidden = online();
  renderAllUI();
  $('savedAt').textContent = saved ? `불러옴 · ${fmtDate(saved.updatedAt)}` : '';
  if (!settings.keys.anthropic && !settings.keys.google && !settings.keys.openai) {
    setStatus($('composeStatus'), '처음이라면 「설정」에서 AI 키를 하나 넣어 주세요. 나눈 원고는 키 없이도 카드로 만들 수 있어요.');
  }
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => watchForUpdates(app, reg, () => !composeCtl && !artCtl && !artBusy.size && $('modal').hidden))
      .catch(() => { /* offline support is optional */ });
  }
  await handleCanvaLanding();
  void startDriveSync(app, driveDeps);
}

void start();

// exposed for automated browser checks
declare global { interface Window { __cardnovel?: { work: () => Work } } }
window.__cardnovel = { work: () => work };
