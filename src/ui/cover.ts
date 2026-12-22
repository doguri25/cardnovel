// 「후보」: a few pictures for one card with different compositions, shown as finished cards; the writer picks one.
// The cover gets three (key object · the place · a figure from behind), a body card two (people up close · the whole place).
import type { App } from '../app';
import { CARD_VARIANTS, COVER_VARIANTS, drawCard, type CardRefs } from '../ai/compose';
import { pictureMessage } from '../canva';
import type { Work } from '../model';
import { cardHeight, ensureFonts, renderCard, srcOf, W } from '../render';
import { confirmBox, esc, openModal, toast } from './dom';

interface Slot { img?: string; svg?: string; error?: string; busy: boolean }

const COVER_NAMES = ['핵심 사물', '무대 전경', '인물 뒷모습'];
const CARD_NAMES = ['인물 가까이', '장소 전경'];

/** The compositions drawn for card `index`. */
export const variantsFor = (index: number): string[] => (index === 0 ? COVER_VARIANTS : CARD_VARIANTS);

async function cardPreview(w: Work, index: number, pic: { img?: string; svg?: string }): Promise<string> {
  const draft: Work = { ...w, cards: w.cards.map((c, i) => (i === index ? { ...c, img: pic.img, svg: pic.svg } : c)) };
  if (!pic.img) delete draft.cards[index].img;
  if (!pic.svg) delete draft.cards[index].svg;
  const c = document.createElement('canvas');
  c.width = W; c.height = cardHeight(w);
  await ensureFonts(draft);
  await renderCard(c.getContext('2d')!, draft, index);
  const s = document.createElement('canvas');
  s.width = 400; s.height = Math.round((400 * c.height) / W);
  s.getContext('2d')!.drawImage(c, 0, 0, s.width, s.height);
  return s.toDataURL('image/jpeg', 0.86);
}

/** `price`: estimated dollars per picture, or null for Canva AI (it uses the writer's Canva AI allowance instead).
 *  `prepare`: runs once the writer said yes to the cost, before drawing (the card's scene is written then);
 *  gives where the card is now, or -1 when it is gone. */
export async function openCandidates(app: App, index: number, refs: () => CardRefs | null, label: string, price: number | null, onPicked: () => void, prepare?: () => Promise<number>): Promise<void> {
  const ai = app.imageAI();
  if (!ai) { toast(`${label} 키를 먼저 넣어 주세요.`); app.openSettings(); return; }
  const w = app.work();
  const card = w.cards[index];
  if (!card || card.kind === 'outro') return;
  const isCover = index === 0;
  const variants = variantsFor(index);
  const names = isCover ? COVER_NAMES : CARD_NAMES;
  const n = variants.length;
  let num = String(index + 1).padStart(2, '0');
  const what = isCover ? '표지 그림' : `${num}번 카드 그림`;
  const cost = price === null ? 'Canva AI 사용량이 차감돼요.' : `예상 비용은 약 $${(price * n).toFixed(2)}예요.`;
  const how = isCover ? '가까이 본 핵심 사물 · 무대 전경 · 인물 뒷모습, 세 가지 구도로 그려요.' : '인물 표정이 보이는 가까운 장면 · 장소와 분위기가 보이는 넓은 장면, 두 가지 구도로 그려요.';
  if (!(await confirmBox(`${what} 후보 ${n}장을 ${label}(으)로 그립니다. ${cost}`, { ok: '후보 그리기', detail: [how, `마음에 드는 하나를 고르면 ${isCover ? '표지' : '이 카드'}에 들어가고, 나머지는 버려요.`] }))) return;
  if (prepare) {
    // the card can be moved while its scene is written
    index = await prepare();
    if (index < 0) return;
    num = String(index + 1).padStart(2, '0');
  }

  const slots: Slot[] = variants.map(() => ({ busy: true }));
  const previews: (string | null)[] = variants.map(() => null);
  const ctl = new AbortController();
  const id = card.id;
  const current = srcOf(card) ? await cardPreview(w, index, { img: card.img, svg: card.svg }) : null;
  let box: HTMLElement | null = null;

  const paint = () => {
    if (!box) return;
    box.querySelector('#candSlots')!.innerHTML = slots.map((s, i) => `
      <figure class="cand ${s.busy ? 'busy' : ''}">
        ${previews[i] ? `<img alt="후보 ${i + 1}" src="${previews[i]}">` : `<div class="ph">${s.error ? esc(s.error) : '그리는 중…'}</div>`}
        <figcaption>${names[i] ?? `후보 ${i + 1}`}</figcaption>
        <button class="btn small ${previews[i] ? 'primary' : ''}" type="button" data-pick="${i}" ${previews[i] ? '' : 'disabled'}>이걸로</button>
      </figure>`).join('') + (current ? `<figure class="cand now"><img alt="지금 그림" src="${current}"><figcaption>지금 그림</figcaption><button class="btn small" type="button" data-a="keep">그대로 두기</button></figure>` : '');
  };

  openModal(`
    <div class="panel-head"><h2>${isCover ? '표지 후보' : `${num}번 카드 후보`}</h2><button class="btn icon" type="button" data-a="close" aria-label="닫기"><svg viewBox="0 0 24 24"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4l-6.3 6.3-1.4-1.4L9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z"/></svg></button></div>
    <p class="hint" style="margin:0 0 12px">${isCover ? '첫 장이 게시물의 얼굴이에요. 제목·훅과 함께 보이는 모습으로 비교해 고르세요.' : '글과 함께 보이는 완성 카드 모습으로 비교해 고르세요.'}</p>
    <div class="cand-grid" id="candSlots"></div>`,
  {
    size: 'wide',
    // a candidate still drawing when the window closes has nowhere to show
    onClose: () => { ctl.abort(); box = null; },
    wire: (b, close) => {
      box = b;
      b.querySelector('[data-a="close"]')!.addEventListener('click', close);
      b.addEventListener('click', (e) => {
        const el = e.target as HTMLElement;
        if (el.closest('[data-a="keep"]')) { close(); return; }
        const pick = el.closest<HTMLElement>('[data-pick]');
        if (!pick) return;
        const s = slots[Number(pick.dataset.pick)];
        if (!s || (!s.img && !s.svg)) return;
        // the card it was drawn for, wherever it is now; gone (another work opened) → nothing to put it on
        const c = app.work().cards.find((k) => k.id === id);
        if (!c) { close(); return; }
        delete c.img; delete c.svg;
        if (s.img) c.img = s.img;
        if (s.svg) c.svg = s.svg;
        c.imgSource = ai.provider;
        c.imgPos = 'center';
        app.save(); onPicked(); app.scheduleRender();
        close();
        toast(`고른 그림을 ${isCover ? '표지' : `${num}번 카드`}에 넣었어요.`);
      });
      paint();
    },
  });

  // two at a time, like 「모든 그림 그리기」
  let next = 0;
  const worker = async () => {
    while (next < n && !ctl.signal.aborted) {
      const i = next++;
      try {
        const out = await drawCard(w, index, ai, refs(), ctl.signal, variants[i]);
        slots[i] = { ...out, busy: false };
        previews[i] = await cardPreview(w, index, out);
      } catch (e) {
        slots[i] = { busy: false, error: pictureMessage(e) };
      }
      paint();
    }
  };
  await Promise.all([worker(), worker()]);
}
