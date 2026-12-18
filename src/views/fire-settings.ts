// Settings › FIRE: the goal and its withdrawal rate, the historical simulation, the taxes and which
// funds make up the FIRE capital (config.fire). The FIRE view only shows results; this is where they
// are set.

import { t } from '../i18n';
import { monthKey } from '../lib/dates';
import { type Bracket, type FireConfig, planChanged, SAVINGS_BRACKETS } from '../lib/fire';
import type { Model } from '../model';
import { store } from '../store';
import { section, segmented } from '../ui/components';
import { money0, monthLong } from '../ui/format';
import { el, html, type Raw } from '../ui/html';
import { toast } from '../ui/toast';
import { fund, startPoint } from './fire';
import type { ViewContext } from './types';

const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);

type NumKey = {
  [K in keyof FireConfig]: FireConfig[K] extends number ? K : never;
}[keyof FireConfig];

/** Settings › FIRE. Without imported movements the goal can be set, but no fund assigned. */
export function fireSection(root: HTMLElement, ctx: ViewContext): void {
  const m = ctx.model;
  const cfg = store.config.value.fire;
  const lastMonths = m?.closedMonths.slice(-12) ?? [];
  const suggested = lastMonths.length
    ? Math.max(Math.round(sum(lastMonths) / lastMonths.length / 10) * 10, 0)
    : 0;
  // Drafts of the fields (and of the brackets) survive repaints in the view's state until saved: a
  // fund put in or out below is saved at once and repaints the form.
  const s = ctx.state as { fireBrackets?: Bracket[]; fireDraft?: Record<string, string> };
  const draft = s.fireDraft;
  const value = (k: NumKey) =>
    draft?.[k] ?? (k === 'contribution' && !cfg.net && !cfg.contribution ? suggested : cfg[k]);
  const num = (k: NumKey, label: string, step: number, suffix: string, hint = '') => html`
    <label class="field"><span>${label}</span><span class="with-suffix"><input type="number" step="${step}" min="0" data-key="${k}" value="${value(k)}" inputmode="decimal"><i>${suffix}</i></span>${hint ? html`<small>${hint}</small>` : ''}</label>`;
  s.fireBrackets ??= cfg.taxBrackets.map((b) => ({ ...b }));
  const brackets = s.fireBrackets;

  const box = el(html`
    <div class="fire-settings">
      ${section(t('settings.fire'), t('fire.cfg.sub'), cfg.net > 0 ? html`<a class="btn small" href="#fire">${t('fire.cfg.see')}</a>` : '')}
      <h3 class="sub">${t('fire.cfg.goal')}</h3>
      <div class="fields">
        ${num('net', t('fire.cfg.net'), 50, t('fire.unit.month'), t('fire.cfg.net.hint'))}
        ${num('rate', t('fire.cfg.rate'), 0.1, '%', t('fire.cfg.rate.hint'))}
        ${num('fixed', t('fire.cfg.fixed'), 50, t('fire.unit.month'), t('fire.cfg.fixed.hint'))}
        ${num('contribution', t('fire.cfg.contribution'), 50, t('fire.unit.month'), t('fire.cfg.contribution.hint'))}
        ${num('ret', t('fire.cfg.ret'), 0.5, '%', t('fire.cfg.ret.hint'))}
        ${num('inflation', t('fire.cfg.inflation'), 0.1, '%', t('fire.cfg.inflation.hint'))}
        ${num('birthYear', t('fire.cfg.birthYear'), 1, '', t('fire.cfg.birthYear.hint'))}
      </div>
      <h3 class="sub">${t('fire.cfg.sim')}</h3>
      <div class="fields">
        ${num('horizon', t('fire.cfg.horizon'), 1, t('fire.unit.years'), t('fire.cfg.horizon.hint'))}
        ${num('equityHaircut', t('fire.cfg.equityHaircut'), 0.5, '%', t('fire.cfg.equityHaircut.hint'))}
      </div>
      <h3 class="sub">${t('fire.cfg.tax')}</h3>
      <p class="note fire-tax-note">${t('fire.cfg.tax.hint')}</p>
      <div class="fire-brackets">
        ${brackets.map(
          (b, i) => html`
            <div class="fire-bracket">
              ${
                b.upTo === null
                  ? html`<span class="fire-bracket-rest">${t('fire.cfg.bracket.rest')}</span>`
                  : html`<label class="with-suffix"><span class="muted">${t('fire.cfg.bracket.upTo')}</span><input type="number" min="0" step="1000" data-bracket="${i}" data-part="upTo" value="${b.upTo}"><i>€</i></label>`
              }
              <label class="with-suffix"><input type="number" min="0" max="100" step="0.5" data-bracket="${i}" data-part="rate" value="${b.rate}"><i>%</i></label>
              ${b.upTo !== null && brackets.length > 1 ? html`<button class="link" data-do="removeBracket" data-index="${i}" aria-label="${t('fire.cfg.bracket.remove')}">×</button>` : ''}
            </div>`,
        )}
        <div class="fire-bracket-actions">
          <button class="btn small" data-do="addBracket">${t('fire.cfg.bracket.add')}</button>
          <button class="btn small" data-do="resetBrackets">${t('fire.cfg.bracket.reset')}</button>
        </div>
      </div>
      <div class="fields">
        ${num('allowance', t('fire.cfg.allowance'), 50, '€', t('fire.cfg.allowance.hint'))}
        ${num('wealthExempt', t('fire.cfg.wealthExempt'), 10000, '€', t('fire.cfg.wealthExempt.hint'))}
        ${num('wealthRate', t('fire.cfg.wealthRate'), 0.05, '%', t('fire.cfg.wealthRate.hint'))}
      </div>
      <h3 class="sub">${t('fire.cfg.assign')}</h3>
      <p class="note">${t('fire.cfg.assign.hint')}</p>
      ${m ? assignTable(m, cfg) : html`<p class="note">${t('fire.cfg.assign.noData')}</p>`}
      <div class="save-actions">
        <button class="btn primary" data-do="save">${t('fire.cfg.save')}</button>
        ${cfg.start ? html`<button class="btn" data-do="restart">${t('fire.cfg.restart')}</button>` : ''}
        ${cfg.start ? html`<span class="note">${t('fire.cfg.startedOn', { date: monthLong(monthKey(cfg.start.day)) })}</span>` : ''}
      </div>
    </div>`);
  root.append(box);

  box.addEventListener('input', (e) => {
    const i = e.target as HTMLInputElement;
    if (!i.dataset.bracket) return;
    const b = brackets[Number(i.dataset.bracket)]!;
    const v = Number(i.value);
    if (i.dataset.part === 'rate') b.rate = v;
    else b.upTo = v;
  });

  box.addEventListener('click', async (e) => {
    const target = e.target as Element;
    const seg = target.closest<HTMLElement>('[data-seg^="fund:"], [data-seg^="class:"]');
    const option = target.closest<HTMLElement>('[data-value]');
    if (seg && option && m) {
      const [kind, id] = [
        seg.dataset.seg!.split(':')[0],
        seg.dataset.seg!.slice(seg.dataset.seg!.indexOf(':') + 1),
      ];
      const out = option.dataset.value === 'out';
      s.fireDraft = readDraft(box);
      const isins = kind === 'class' ? (m.planClasses.find((c) => c.name === id)?.isins ?? []) : [id];
      const before = { ...cfg, excluded: [...cfg.excluded] };
      await store.config.update((c) => {
        const rest = c.fire.excluded.filter((i) => !isins.includes(i));
        c.fire.excluded = out ? [...rest, ...isins] : rest;
        // Another capital is another plan: the pace starts again (on the next paint's model).
        if (c.fire.start && planChanged(before, c.fire)) c.fire.start = startPoint(m, c.fire);
      });
      ctx.recompute();
      return;
    }
    const b = target.closest<HTMLElement>('[data-do]');
    if (!b) return;
    const what = b.dataset.do;
    if (what === 'addBracket') {
      const last = brackets.filter((x) => x.upTo !== null).at(-1);
      brackets.splice(brackets.length - 1, 0, { upTo: (last?.upTo ?? 0) + 10000, rate: last?.rate ?? 0 });
      ctx.rerender();
    } else if (what === 'removeBracket') {
      brackets.splice(Number(b.dataset.index), 1);
      ctx.rerender();
    } else if (what === 'resetBrackets') {
      s.fireBrackets = SAVINGS_BRACKETS.map((x) => ({ ...x }));
      ctx.rerender();
    } else if (what === 'save') {
      const next = readSettings(box, cfg, brackets);
      if (typeof next === 'string') {
        toast(next, 'error');
        return;
      }
      const first = !(cfg.net > 0);
      const restart = cfg.start !== null && planChanged(cfg, next);
      await store.config.update((c) => {
        c.fire = next;
        if (m && (!c.fire.start || restart) && c.fire.net > 0) c.fire.start = startPoint(m, c.fire);
      });
      s.fireBrackets = undefined;
      s.fireDraft = undefined;
      toast(t(restart ? 'fire.cfg.savedRestarted' : 'fire.cfg.saved'));
      // The first goal is saved to be seen: straight to the results.
      if (first && next.net > 0 && m) ctx.navigate('fire');
      else ctx.rerender();
    } else if (what === 'restart' && m) {
      await store.config.update((c) => {
        c.fire.start = startPoint(m, c.fire);
      });
      ctx.rerender();
    }
  });
}

/** What the fields hold now, as typed. */
function readDraft(box: HTMLElement): Record<string, string> {
  const d: Record<string, string> = {};
  for (const i of box.querySelectorAll<HTMLInputElement>('input[data-key]')) d[i.dataset.key!] = i.value;
  return d;
}

/** The form's values, or the text of what is wrong. */
function readSettings(box: HTMLElement, cfg: FireConfig, brackets: Bracket[]): FireConfig | string {
  const next: FireConfig = { ...cfg, excluded: [...cfg.excluded], taxBrackets: [] };
  for (const i of box.querySelectorAll<HTMLInputElement>('input[data-key]')) {
    const v = Number(i.value);
    if (i.value.trim() === '' || !Number.isFinite(v) || v < 0) return t('fire.cfg.invalid');
    (next as unknown as Record<string, number>)[i.dataset.key!] = v;
  }
  next.birthYear = Math.round(next.birthYear);
  // 0 = unknown; otherwise a real year of birth (an age typed by mistake would make the allowance wrong).
  if (next.birthYear !== 0 && (next.birthYear < 1900 || next.birthYear > new Date().getFullYear()))
    return t('fire.cfg.invalidBirthYear');
  next.horizon = Math.min(Math.max(Math.round(next.horizon), 1), 80);
  if (!(next.rate > 0 && next.rate < 100)) return t('fire.cfg.invalidRate');
  const sorted = brackets.filter((b) => b.upTo !== null).sort((a, b) => a.upTo! - b.upTo!);
  const rest = brackets.find((b) => b.upTo === null) ?? { upTo: null, rate: sorted.at(-1)?.rate ?? 0 };
  next.taxBrackets = [...sorted, rest].map((b) => ({ upTo: b.upTo, rate: b.rate }));
  if (next.taxBrackets.some((b) => !(b.rate >= 0 && b.rate <= 100) || (b.upTo !== null && !(b.upTo > 0))))
    return t('fire.cfg.invalid');
  return next;
}

/** Whether each open fund is in the FIRE capital, grouped by plan class; a class can be moved at once. */
function assignTable(m: Model, cfg: FireConfig): Raw {
  const options = [
    { value: 'in', text: t('fire.assign.in') },
    { value: 'out', text: t('fire.assign.out') },
  ];
  const state = (isin: string) => (cfg.excluded.includes(isin) ? 'out' : 'in');
  const open = m.pos.filter((x) => x.units > 0);
  const groups: { name: string; cls: string | null; isins: string[] }[] = [];
  const seen = new Set<string>();
  for (const c of m.planClasses) {
    const isins = open.map((x) => x.isin).filter((i) => c.isins.includes(i));
    if (!isins.length) continue;
    groups.push({ name: c.name, cls: c.name, isins });
    for (const i of isins) seen.add(i);
  }
  const rest = open.map((x) => x.isin).filter((i) => !seen.has(i));
  if (rest.length) groups.push({ name: t('plan.outside'), cls: null, isins: rest });
  const value = (isin: string) => open.find((x) => x.isin === isin)?.value ?? 0;
  return html`
    <div class="fire-assign">
      ${groups.map((g) => {
        const states = new Set(g.isins.map(state));
        const common = states.size === 1 ? [...states][0]! : '';
        return html`
          <div class="fire-assign-group">
            <div class="fire-assign-row head">
              <span>${g.name}</span>
              ${g.cls !== null && g.isins.length > 1 ? segmented(`class:${g.cls}`, options, common) : html`<span></span>`}
            </div>
            ${g.isins.map(
              (i) => html`
                <div class="fire-assign-row">
                  <span title="${i}">${fund(i)} <small class="muted">${money0(value(i))}</small></span>
                  ${segmented(`fund:${i}`, options, state(i))}
                </div>`,
            )}
          </div>`;
      })}
    </div>`;
}
