/**
 * The photos or video attached to a post that is being written.
 *
 *   choose files → check what they really are (sniffType) and the post rules
 *   → photos are re-encoded right away, so the preview shows exactly what will
 *     be posted; videos are checked for length and playability
 *   → on Publish, each file is uploaded with a progress bar
 *   → a failed upload can be retried (only the failed files are sent again)
 *     or removed; uploads can be cancelled.
 *
 * Files that were uploaded but never ended up in a post (the writer removed
 * them, cancelled, or left the page) are deleted again, so they don't use up
 * storage.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccountError } from '../account/api';
import type { NewMedia, SocialApi } from '../social/api';
import { probeVideo, preparePostImage } from './process';
import { sniffFile } from './sniff';
import { planSelection, type MediaKind } from './validate';

export type DraftStatus = 'preparing' | 'ready' | 'uploading' | 'uploaded' | 'failed' | 'broken';

export interface DraftItem {
  key: string;
  name: string;
  kind: MediaKind;
  status: DraftStatus;
  /** A local link to exactly what will be uploaded (the re-encoded photo, or the video). */
  previewUrl: string | null;
  blob: Blob | null;
  mime: string;
  ext: string;
  width: number;
  height: number;
  durationMs: number | null;
  /** Size chosen, and size that will be uploaded (photos shrink). */
  originalBytes: number;
  bytes: number;
  /** 0–1 while uploading. */
  progress: number;
  /** Set once the file is in storage. */
  path: string | null;
  error: string | null;
  alt: string;
}

let counter = 0;
const nextKey = () => `m${++counter}`;

export interface MediaDraft {
  items: DraftItem[];
  /** Problems with the files just chosen (wrong type, too many...). */
  notices: string[];
  add(files: File[]): Promise<void>;
  remove(key: string): void;
  setAlt(key: string, alt: string): void;
  clearNotices(): void;
  /** True while any photo is still being processed. */
  preparing: boolean;
  uploading: boolean;
  /** Overall upload progress, 0–1, weighted by file size. */
  progress: number;
  /** Uploads everything not yet uploaded. Resolves true when all files are in storage. */
  uploadAll(userId: string): Promise<boolean>;
  cancelUploads(): void;
  /** The media list for createPost(). Only valid after uploadAll() returned true. */
  toNewMedia(): NewMedia[];
  /** Call after the post is published: its files now belong to the post and must stay. */
  commit(): void;
}

export function useMediaDraft(social: SocialApi | null): MediaDraft {
  const [items, setItems] = useState<DraftItem[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  // The latest list, readable straight after a change (state only catches up on the next render).
  const itemsRef = useRef(items);
  const change = useCallback((next: (old: DraftItem[]) => DraftItem[]) => {
    itemsRef.current = next(itemsRef.current);
    setItems(itemsRef.current);
  }, []);
  const abortRef = useRef<AbortController | null>(null);
  const committed = useRef(false);
  const socialRef = useRef(social);
  socialRef.current = social;

  const patch = useCallback((key: string, update: Partial<DraftItem>) => {
    change((old) => old.map((i) => (i.key === key ? { ...i, ...update } : i)));
  }, [change]);

  // Leaving the page: stop uploads, free previews, delete files that never made it into a post.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      const left = itemsRef.current;
      for (const i of left) if (i.previewUrl) URL.revokeObjectURL(i.previewUrl);
      if (!committed.current) {
        const orphans = left.map((i) => i.path).filter((p): p is string => !!p);
        if (orphans.length) void socialRef.current?.removeMedia(orphans);
      }
    },
    [],
  );

  const add = useCallback(
    async (files: File[]) => {
      const sniffed = await Promise.all(files.map((f) => sniffFile(f).catch(() => null)));
      const current = itemsRef.current.filter((i) => i.status !== 'broken');
      const plan = planSelection(
        current,
        files.map((f, i) => ({ name: f.name, size: f.size, sniffed: sniffed[i] ?? null })),
      );
      setNotices(plan.errors);
      const fresh: DraftItem[] = plan.accepted.map(({ index, kind, type }) => ({
        key: nextKey(),
        name: files[index]!.name,
        kind,
        status: 'preparing',
        previewUrl: null,
        blob: null,
        mime: type,
        ext: '',
        width: 0,
        height: 0,
        durationMs: null,
        originalBytes: files[index]!.size,
        bytes: 0,
        progress: 0,
        path: null,
        error: null,
        alt: '',
      }));
      if (!fresh.length) return;
      change((old) => [...old, ...fresh]);

      await Promise.all(
        fresh.map(async (item, n) => {
          const file = files[plan.accepted[n]!.index]!;
          try {
            if (item.kind === 'image') {
              const img = await preparePostImage(file);
              patch(item.key, {
                status: 'ready',
                blob: img.blob,
                mime: img.mime,
                ext: img.ext,
                width: img.width,
                height: img.height,
                bytes: img.blob.size,
                previewUrl: URL.createObjectURL(img.blob),
              });
            } else {
              const info = await probeVideo(file);
              patch(item.key, {
                status: 'ready',
                blob: file,
                ext: item.mime === 'video/webm' ? 'webm' : 'mp4',
                width: info.width,
                height: info.height,
                durationMs: info.durationMs,
                bytes: file.size,
                previewUrl: URL.createObjectURL(file),
              });
            }
          } catch (err) {
            patch(item.key, { status: 'broken', error: err instanceof Error ? err.message : 'This file could not be used.' });
          }
        }),
      );
    },
    [patch],
  );

  const remove = useCallback((key: string) => {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item) return;
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    if (item.path) void socialRef.current?.removeMedia([item.path]);
    change((old) => old.filter((i) => i.key !== key));
  }, [change]);

  const setAlt = useCallback((key: string, alt: string) => patch(key, { alt }), [patch]);

  const uploadAll = useCallback(
    async (userId: string) => {
      const api = socialRef.current;
      if (!api) return false;
      const todo = itemsRef.current.filter((i) => i.status === 'ready' || i.status === 'failed');
      if (itemsRef.current.some((i) => i.status === 'preparing' || i.status === 'broken')) return false;
      const controller = new AbortController();
      abortRef.current = controller;
      setUploading(true);
      let ok = true;
      // One at a time: on a slow phone connection that finishes the first file sooner,
      // and a failure stops early instead of wasting data on the rest.
      for (const item of todo) {
        if (controller.signal.aborted) {
          ok = false;
          break;
        }
        // A fresh random name for every attempt, so a half-finished upload can never collide.
        const path = api.newMediaPath(userId, item.ext);
        patch(item.key, { status: 'uploading', progress: 0, error: null });
        try {
          await api.uploadMedia(path, item.blob!, item.mime, {
            signal: controller.signal,
            onProgress: (progress) => patch(item.key, { progress }),
          });
          patch(item.key, { status: 'uploaded', progress: 1, path });
        } catch (err) {
          ok = false;
          const cancelled = controller.signal.aborted || (err instanceof AccountError && err.code === 'cancelled');
          patch(item.key, {
            status: cancelled ? 'ready' : 'failed',
            progress: 0,
            error: cancelled ? null : err instanceof AccountError ? err.message : 'The upload failed.',
          });
          if (cancelled) break;
          // Keep going: the other files may still upload, and only the failed one needs a retry.
        }
      }
      abortRef.current = null;
      setUploading(false);
      return ok;
    },
    [patch],
  );

  const cancelUploads = useCallback(() => abortRef.current?.abort(), []);

  const toNewMedia = useCallback(
    (): NewMedia[] =>
      itemsRef.current.map((i) => ({
        path: i.path!,
        kind: i.kind,
        width: i.width,
        height: i.height,
        ...(i.kind === 'video' ? { duration_ms: i.durationMs ?? 0 } : {}),
        ...(i.kind === 'image' && i.alt.trim() ? { alt_text: i.alt.trim() } : {}),
      })),
    [],
  );

  const totalBytes = items.reduce((sum, i) => sum + (i.bytes || 0), 0);
  const doneBytes = items.reduce((sum, i) => sum + (i.bytes || 0) * (i.status === 'uploaded' ? 1 : i.progress), 0);

  return {
    items,
    notices,
    add,
    remove,
    setAlt,
    clearNotices: useCallback(() => setNotices([]), []),
    preparing: items.some((i) => i.status === 'preparing'),
    uploading,
    progress: totalBytes ? doneBytes / totalBytes : 0,
    uploadAll,
    cancelUploads,
    toNewMedia,
    commit: useCallback(() => {
      committed.current = true;
    }, []),
  };
}
