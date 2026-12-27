import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isValidMediaUrl } from '@scruple-marketplace/shared';
import {
  BlossomUploadError,
  uploadBlob,
  type BlossomBlobDescriptor,
} from '../lib/blossom-client';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';

export interface MediaUploaderProps {
  images: string[];
  onChange: (images: string[]) => void;
  maxImages?: number;
  single?: boolean;
  label?: string;
  disabled?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
}

interface PendingUpload {
  id: string;
  name: string;
  progress: number;
  error?: string;
  controller: AbortController;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'].includes(ext);
}

export const MediaUploader: React.FC<MediaUploaderProps> = ({
  images,
  onChange,
  maxImages = 12,
  single = false,
  label,
  disabled = false,
  onUploadingChange,
}) => {
  const { signer } = useAuth();
  const { config } = useMarketplace();

  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');

  const inputRef = useRef<HTMLInputElement | null>(null);
  const imagesRef = useRef(images);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  useEffect(() => {
    onUploadingChange?.(pending.some((p) => !p.error));
  }, [pending, onUploadingChange]);

  const effectiveLimit = single ? 1 : maxImages;
  const blossomUrl = config.blossomUrl?.trim() ?? '';
  const maxBytes = config.blossomUploadMaxBytes > 0 ? config.blossomUploadMaxBytes : 10 * 1024 * 1024;
  const canUpload = Boolean(signer && blossomUrl && !disabled);

  const pushImageUrl = useCallback(
    (url: string) => {
      const clean = url.trim();
      if (!clean) return;
      if (single) {
        imagesRef.current = [clean];
        onChange([clean]);
        return;
      }
      if (imagesRef.current.includes(clean)) return;
      if (imagesRef.current.length >= effectiveLimit) return;
      const next = [...imagesRef.current, clean];
      imagesRef.current = next;
      onChange(next);
    },
    [single, effectiveLimit, onChange],
  );

  const uploadFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      if (!signer) {
        setError('Sign in with Nostr to upload images to Blossom.');
        return;
      }
      if (!blossomUrl) {
        setError('Blossom media server is not configured.');
        return;
      }

      setError(null);
      const slotsLeft = single
        ? 1
        : Math.max(0, effectiveLimit - imagesRef.current.length);
      if (slotsLeft <= 0) {
        setError(`Maximum of ${effectiveLimit} images reached.`);
        return;
      }

      const selected = files.slice(0, slotsLeft);
      for (const file of selected) {
        if (!isImageFile(file)) {
          setError(`Unsupported file: ${file.name}. Upload PNG, JPEG, WebP, GIF, or AVIF images.`);
          continue;
        }
        if (file.size > maxBytes) {
          setError(
            `${file.name} is ${formatBytes(file.size)} (limit is ${formatBytes(maxBytes)}).`,
          );
          continue;
        }

        const id =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const controller = new AbortController();

        setPending((prev) => [
          ...prev,
          { id, name: file.name || 'image', progress: 0, controller },
        ]);

        void uploadBlob({
          signer,
          blossomUrl,
          file,
          maxBytes,
          signal: controller.signal,
          onProgress: (prog) => {
            setPending((prev) =>
              prev.map((item) =>
                item.id === id ? { ...item, progress: prog.fraction } : item,
              ),
            );
          },
        })
          .then((descriptor: BlossomBlobDescriptor) => {
            setPending((prev) => prev.filter((item) => item.id !== id));
            pushImageUrl(descriptor.url);
          })
          .catch((err: unknown) => {
            const reason = err instanceof BlossomUploadError ? err.reason : '';
            if (reason === 'aborted') {
              setPending((prev) => prev.filter((item) => item.id !== id));
              return;
            }
            setPending((prev) =>
              prev.map((item) =>
                item.id === id
                  ? { ...item, error: err instanceof Error ? err.message : 'Upload failed.' }
                  : item,
              ),
            );
          });
      }
    },
    [signer, blossomUrl, maxBytes, single, effectiveLimit, pushImageUrl],
  );

  const handleAddUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    if (!isValidMediaUrl(trimmed)) {
      setError('Enter a valid https:// or /media/ image URL.');
      return;
    }
    setError(null);
    pushImageUrl(trimmed);
    setUrlInput('');
  };

  const removeAt = (idx: number) => {
    const next = images.filter((_, i) => i !== idx);
    imagesRef.current = next;
    onChange(next);
  };

  const moveAt = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    imagesRef.current = next;
    onChange(next);
  };

  const maxLabel = useMemo(() => formatBytes(maxBytes), [maxBytes]);

  return (
    <div
      className={`media-uploader${dragActive ? ' drag-active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (canUpload) setDragActive(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (canUpload) uploadFiles(e.dataTransfer.files);
      }}
    >
      {label && <div className="field-label">{label}</div>}

      <div className="media-uploader-head">
        <button
          type="button"
          className="btn btn-xs btn-subtle"
          disabled={!canUpload || (!single && images.length >= effectiveLimit)}
          onClick={() => inputRef.current?.click()}
        >
          + UPLOAD {single ? 'IMAGE' : 'IMAGES'}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
          multiple={!single}
          hidden
          onChange={(e) => {
            if (e.target.files) uploadFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="media-uploader-hint">
          {!signer
            ? 'SIGN IN TO UPLOAD VIA BLOSSOM'
            : `DRAG & DROP · ${images.length}/${effectiveLimit} · MAX ${maxLabel.toUpperCase()}`}
        </span>
      </div>

      <div className="media-url-row">
        <input
          type="text"
          className="input input-mono"
          placeholder="Or paste /media/... or https:// image URL"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          disabled={disabled || (!single && images.length >= effectiveLimit)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAddUrl();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          disabled={disabled || !urlInput.trim()}
          onClick={handleAddUrl}
        >
          ADD URL
        </button>
      </div>

      {error && (
        <div className="callout" style={{ marginTop: '0.65rem' }} role="alert">
          {error}
        </div>
      )}

      {pending.length > 0 && (
        <div className="media-upload-queue">
          {pending.map((item) => (
            <div key={item.id} className="media-upload-row">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span className="mono-micro">{item.name}</span>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => {
                    item.controller.abort();
                    setPending((prev) => prev.filter((p) => p.id !== item.id));
                  }}
                >
                  {item.error ? 'DISMISS' : 'CANCEL'}
                </button>
              </div>
              {item.error ? (
                <div className="field-error">{item.error}</div>
              ) : (
                <div className="media-upload-progress">
                  <span
                    className="media-upload-progress-bar"
                    style={{ width: `${Math.round(item.progress * 100)}%` }}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {images.length > 0 && (
        <div className="media-thumb-grid">
          {images.map((url, idx) => (
            <div key={`${url}-${idx}`} className="media-thumb-card">
              {!single && idx === 0 && <span className="media-thumb-cover">COVER</span>}
              <div className="media-thumb-frame">
                <img src={url} alt={`Listing media ${idx + 1}`} loading="lazy" referrerPolicy="no-referrer" />
              </div>
              <div className="media-thumb-actions">
                {!single && (
                  <>
                    <button
                      type="button"
                      className="media-thumb-btn"
                      disabled={idx === 0 || disabled}
                      aria-label="Move left"
                      onClick={() => moveAt(idx, -1)}
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="media-thumb-btn"
                      disabled={idx === images.length - 1 || disabled}
                      aria-label="Move right"
                      onClick={() => moveAt(idx, 1)}
                    >
                      →
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="media-thumb-btn"
                  disabled={disabled}
                  aria-label="Remove image"
                  onClick={() => removeAt(idx)}
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
