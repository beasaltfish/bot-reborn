import type { ReactNode } from 'react';
import { DEFAULT_PERSONA, MAX_PERSONA } from '../../core/brain.js';
import { defaultReply, resolveBody } from '../../core/bodies.js';
import { t } from './i18n';
import { TokenBox } from './TokenBox';
import type { Detail, Patch } from './types';

// The phone is this character's body, so it is paired here; the body itself
// has its own tab, and the optional reflex layer is under Advanced at the
// bottom. What stays in front is the token, for a device that cannot scan a
// code.
export function BasicTab({ detail, update, onToken, advanced }:
  { detail: Detail; update(p: Patch): void; onToken(token: string): void; advanced?: ReactNode }) {
  const c = detail.config;
  // A character with no reply of its own follows its body's preset (a pet
  // barks); showing that is more honest than showing an empty select. A body
  // without `speak` cannot read anything aloud, and the brain falls back to
  // clips there, so the page shows the same value and disables the other one.
  const body = resolveBody(c.body.id ?? 'toy', c.body);
  const speaks = Array.isArray(body.capabilities) && body.capabilities.includes('speak');
  const preset = defaultReply(body.template ?? body.id);
  const reply = speaks ? (c.reply ?? preset) : 'clips';
  // An explicit null is the character saying "follow the body again"; an absent
  // key is an old file and keeps showing the preset it already follows.
  const shown = c.reply === null ? 'inherit' : reply;
  return (
    <>
      <div className="fields">
        <label>{t('name')}
          <input aria-label={t('name')} value={detail.name} onChange={(e) => update({ name: e.target.value })} />
        </label>
        <label>{t('replyLang')}
          <select
            aria-label={t('replyLang')}
            value={c.replyLang ?? 'auto'}
            onChange={(e) => update({ config: { replyLang: e.target.value === 'auto' ? null : (e.target.value as 'zh' | 'en') } })}
          >
            <option value="auto">{t('replyAuto')}</option>
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </label>
        <label>{t('reply')}
          <select
            aria-label={t('reply')}
            value={shown}
            onChange={(e) => update({
              config: { reply: e.target.value === 'inherit' ? null : e.target.value as 'tts' | 'clips' },
            })}
          >
            <option value="inherit">{t('replyInherit')}</option>
            <option value="tts" disabled={!speaks}>{t('replyTts')}</option>
            <option value="clips">{t('replyClips')}</option>
          </select>
          <small>{t('replyHint')}{!speaks && <> {t('replyNoSpeak')}</>}</small>
        </label>
        <label>{t('persona')}
          <textarea
            aria-label={t('persona')} rows={6} maxLength={MAX_PERSONA} placeholder={DEFAULT_PERSONA}
            value={c.persona} onChange={(e) => update({ config: { persona: e.target.value } })}
          />
          <small>{t('personaHint')}</small>
        </label>
        {!c.persona.trim() && (
          <button type="button" className="secondary" onClick={() => update({ config: { persona: DEFAULT_PERSONA } })}>
            {t('personaFromDefault')}
          </button>
        )}
        <label className="check">
          <input type="checkbox" checked={c.wakeWord} onChange={(e) => update({ config: { wakeWord: e.target.checked } })} />
          {t('wakeWord')}
        </label>
        <label className="check">
          <input type="checkbox" checked={c.bargeIn} onChange={(e) => update({ config: { bargeIn: e.target.checked } })} />
          {t('bargeIn')}
          <small>{t('bargeInHint')}</small>
        </label>
      </div>
      <div className="pairing">
        <TokenBox id={detail.id} onToken={onToken} />
      </div>
      {advanced && (
        <details className="advanced">
          <summary>{t('advanced')}</summary>
          {advanced}
        </details>
      )}
    </>
  );
}
