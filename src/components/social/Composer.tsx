import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { cleanAltText, cleanPostBody, LIMITS } from '../../../supabase/functions/_shared/rules.ts';
import { AccountError } from '../../lib/account/api';
import { formatBytes, formatDuration, MEDIA_LIMITS } from '../../lib/media/limits';
import { useMediaDraft, type DraftItem } from '../../lib/media/useMediaDraft';
import type { Post } from '../../lib/social/api';
import { useSocial } from '../../lib/social/SocialProvider';
import { Button } from '../Button';
import { TextAreaField } from '../Field';
import { Icon } from '../Icon';
import { Panel } from '../Panel';
import { QuotedPost } from './QuotedPost';

const ACCEPT = [...MEDIA_LIMITS.imageInputTypes, ...MEDIA_LIMITS.videoTypes].join(',');

type Phase = 'writing' | 'uploading' | 'publishing';

/**
 * Writing a post: words, up to 4 photos or 1 video, optionally quoting a post.
 * Nothing is uploaded until Publish, so an abandoned draft costs no storage.
 */
export function Composer({ userId, quote }: { userId: string; quote?: Post | null }) {
  const social = useSocial()!;
  const navigate = useNavigate();
  const draft = useMediaDraft(social);
  const fileId = useId();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [phase, setPhase] = useState<Phase>('writing');
  const busy = phase !== 'writing';

  const hasMedia = draft.items.length > 0;
  const broken = draft.items.some((i) => i.status === 'broken');
  const images = draft.items.filter((i) => i.kind === 'image').length;
  const hasVideo = draft.items.some((i) => i.kind === 'video');
  const full = hasVideo || images >= MEDIA_LIMITS.maxImages;
  const failed = draft.items.filter((i) => i.status === 'failed').length;
  const canPublish = !busy && !draft.preparing && !broken && (body.trim() !== '' || hasMedia);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canPublish) return;
    let text = '';
    if (body.trim() !== '' || !hasMedia) {
      const clean = cleanPostBody(body);
      if (!clean.ok) return setError(clean.error);
      text = clean.value!;
    }
    for (const item of draft.items) {
      const alt = cleanAltText(item.alt);
      if (!alt.ok) return setError(`Photo "${item.name}": ${alt.error}`);
    }
    setError(undefined);

    if (hasMedia) {
      setPhase('uploading');
      const uploaded = await draft.uploadAll(userId);
      if (!uploaded) {
        setPhase('writing');
        return;
      }
    }
    setPhase('publishing');
    try {
      await social.createPost({ body: text, media: draft.toNewMedia(), quoteOf: quote?.id ?? null });
      draft.commit();
      navigate('/', { state: { posted: true } });
    } catch (err) {
      // The uploaded files are kept, so trying again doesn't upload them twice.
      setError(err instanceof AccountError ? err.message : 'Could not publish. Try again.');
      setPhase('writing');
    }
  };

  return (
    <Panel title={quote ? 'Quote a post' : 'New post'}>
      <form onSubmit={onSubmit} noValidate aria-busy={busy} className="composer">
        <TextAreaField
          label={quote ? 'Add your words' : "What's on your mind?"}
          hint="Plain text. Links and @usernames become clickable."
          maxChars={LIMITS.post}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          error={error}
          rows={5}
          disabled={busy}
        />

        {quote !== undefined && <QuotedPost post={quote} />}

        {hasMedia && (
          <ul className="composer__media" aria-label="Attached photos and video">
            {draft.items.map((item) => (
              <DraftTile
                key={item.key}
                item={item}
                busy={busy}
                onRemove={() => draft.remove(item.key)}
                onAlt={(alt) => draft.setAlt(item.key, alt)}
              />
            ))}
          </ul>
        )}

        {draft.notices.length > 0 && (
          <div className="notice notice--danger" role="alert">
            <ul className="composer__notices">
              {draft.notices.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="composer__attach">
          <label
            className={`button button--secondary button--small${full || busy ? ' button--disabled' : ''}`}
            htmlFor={fileId}
            aria-disabled={full || busy || undefined}
          >
            <Icon name="image" /> {hasMedia ? 'Add more' : 'Add photos or a video'}
          </label>
          <input
            id={fileId}
            className="visually-hidden"
            type="file"
            accept={ACCEPT}
            multiple
            disabled={full || busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) void draft.add(files);
            }}
          />
          <span className="field__hint">
            Up to {MEDIA_LIMITS.maxImages} photos, or 1 video (MP4 or WebM, up to {MEDIA_LIMITS.videoMaxSeconds} seconds and{' '}
            {formatBytes(MEDIA_LIMITS.videoMaxBytes)}). Photos are shrunk and their location details removed.
          </span>
        </div>

        {hasVideo && (
          <p className="notice" role="note">
            <span>
              Videos are uploaded exactly as they are. Phone videos can contain the place where they were recorded, which
              anyone who downloads the video could read. Photos don't have this problem; their location is always removed.
            </span>
          </p>
        )}

        {phase === 'uploading' && (
          <div className="composer__progress" role="status">
            <label htmlFor={`${fileId}-progress`}>Uploading… {Math.round(draft.progress * 100)}%</label>
            <progress id={`${fileId}-progress`} max={100} value={Math.round(draft.progress * 100)} />
          </div>
        )}
        {phase === 'writing' && failed > 0 && (
          <p className="field__error" role="alert">
            {failed === 1 ? '1 file' : `${failed} files`} didn't upload. Press Publish to try again, or remove{' '}
            {failed === 1 ? 'it' : 'them'}.
          </p>
        )}

        <div className="form-actions">
          <Button type="submit" variant="primary" disabled={!canPublish}>
            {phase === 'uploading' ? 'Uploading…' : phase === 'publishing' ? 'Publishing…' : failed > 0 ? 'Try again' : 'Publish'}
          </Button>
          {phase === 'uploading' ? (
            <Button variant="ghost" onClick={draft.cancelUploads}>
              Cancel upload
            </Button>
          ) : (
            <span className="muted">Everyone can read it, including people without an account.</span>
          )}
        </div>
      </form>
    </Panel>
  );
}

function DraftTile({
  item,
  busy,
  onRemove,
  onAlt,
}: {
  item: DraftItem;
  busy: boolean;
  onRemove: () => void;
  onAlt: (alt: string) => void;
}) {
  const altId = useId();
  const label = item.kind === 'video' ? 'video' : 'photo';
  return (
    <li className={`draft draft--${item.status}`}>
      <div className="draft__preview">
        {item.previewUrl && item.kind === 'image' && <img src={item.previewUrl} alt={`Preview of ${item.name}`} />}
        {item.previewUrl && item.kind === 'video' && (
          <video src={item.previewUrl} controls muted playsInline preload="metadata" aria-label={`Preview of ${item.name}`} />
        )}
        {item.status === 'preparing' && <span className="draft__badge">{item.kind === 'image' ? 'Shrinking…' : 'Checking…'}</span>}
        {item.status === 'uploading' && (
          <progress
            className="draft__progress"
            max={100}
            value={Math.round(item.progress * 100)}
            aria-label={`Uploading ${item.name}`}
          />
        )}
        {item.status === 'uploaded' && <span className="draft__badge draft__badge--done">Uploaded</span>}
      </div>
      <div className="draft__info">
        <span className="draft__name">{item.name}</span>
        {item.status !== 'preparing' && item.status !== 'broken' && (
          <span className="draft__meta">
            {item.kind === 'image'
              ? `${item.width}×${item.height} · ${formatBytes(item.bytes)}${
                  item.originalBytes > item.bytes ? ` (was ${formatBytes(item.originalBytes)})` : ''
                }`
              : `${formatDuration(item.durationMs ?? 0)} · ${formatBytes(item.bytes)}`}
          </span>
        )}
        {item.error && (
          <span className="field__error" role="alert">
            {item.error}
          </span>
        )}
        {item.kind === 'image' && item.status !== 'broken' && (
          <>
            <label className="draft__alt-label" htmlFor={altId}>
              Description for people who can't see it <span className="muted">(optional)</span>
            </label>
            <input
              id={altId}
              className="input input--small"
              value={item.alt}
              maxLength={LIMITS.altText}
              onChange={(e) => onAlt(e.target.value)}
              disabled={busy}
            />
          </>
        )}
        <button
          type="button"
          className="button button--ghost button--small"
          onClick={onRemove}
          disabled={busy}
          aria-label={`Remove ${label} ${item.name}`}
        >
          Remove {label}
        </button>
      </div>
    </li>
  );
}
