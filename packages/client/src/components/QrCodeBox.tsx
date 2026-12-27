import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { copyToClipboard } from '../lib/format';

export interface QrCodeBoxProps {
  value: string;
  size?: number;
  label?: string;
  copyText?: string;
  copyLabel?: string;
  caption?: string;
}

export const QrCodeBox: React.FC<QrCodeBoxProps> = ({
  value,
  size = 200,
  label,
  copyText,
  copyLabel = 'COPY',
  caption,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const textToCopy = copyText ?? value;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    let cancelled = false;
    setError(null);

    QRCode.toCanvas(
      canvas,
      value,
      {
        width: size,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#17140d',
          light: '#faf7ef',
        },
      },
      (err) => {
        if (!cancelled && err) {
          setError('Unable to generate QR code.');
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(textToCopy);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="qr-box">
      {label && <div className="mono-label muted">{label}</div>}
      <div className="qr-frame">
        {error ? (
          <div className="mono-micro muted" style={{ padding: '1rem' }}>
            {error}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            width={size}
            height={size}
            aria-label={label ?? 'Scruple payment QR code'}
          />
        )}
      </div>

      <div className="qr-uri-bar">
        <code className="qr-uri-code" title={textToCopy}>
          {textToCopy}
        </code>
        <button
          type="button"
          className="qr-copy-btn"
          onClick={() => void handleCopy()}
        >
          {copied ? 'COPIED ✓' : copyLabel}
        </button>
      </div>

      {caption && <div className="qr-caption">{caption}</div>}
    </div>
  );
};
