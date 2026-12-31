import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Share2, X } from 'lucide-react';
import { renderShareCardCanvas, type ShareCardInput, type ShareCardTheme } from '../engine/shareCard';

interface Props {
  open: boolean;
  card: Omit<ShareCardInput, 'theme'> | null;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

export const ShareCardModal: React.FC<Props> = ({ open, card, onClose, onToast }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [theme, setTheme] = useState<ShareCardTheme>('obsidian');
  const [copied, setCopied] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open || !card || !canvasRef.current) return;
    let alive = true;
    setReady(false);
    void renderShareCardCanvas(canvasRef.current, { ...card, theme }).then(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [open, card, theme]);

  if (!open || !card) return null;

  const fileName = `chess-ultra-${card.cls}-${card.moveNumber}${card.san.replace(/[^a-zA-Z0-9]/g, '')}.png`;

  const getBlob = (): Promise<Blob | null> =>
    new Promise((resolve) => {
      const cv = canvasRef.current;
      if (!cv) return resolve(null);
      cv.toBlob((blob) => resolve(blob), 'image/png');
    });

  const handleDownload = async () => {
    const cv = canvasRef.current;
    if (!cv) return;
    const url = cv.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    onToast?.('Saved shareable PNG card');
  };

  const handleCopy = async () => {
    const blob = await getBlob();
    if (!blob) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setCopied(true);
      onToast?.('Card copied to clipboard');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast?.('Copy blocked in this browser — use Download PNG.');
    }
  };

  const handleNativeShare = async () => {
    const blob = await getBlob();
    if (!blob) return;
    const file = new File([blob], fileName, { type: 'image/png' });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: `${card.cls === 'genius' ? 'Genius' : 'Brilliant'} move: ${card.moveNumber}${
            card.color === 'white' ? '.' : '...'
          } ${card.san}`,
          text: `Found on Chess Ultra — chessfor.smartfools.in`,
        });
      } catch {
        // user cancelled share sheet
      }
    } else {
      void handleDownload();
    }
  };

  return (
    <div className="modal-backdrop share-card-backdrop" onClick={onClose}>
      <div className="share-card-modal" onClick={(e) => e.stopPropagation()}>
        <div className="share-card-head">
          <div>
            <h3>Share {card.cls === 'genius' ? 'Genius' : 'Brilliant'} Card</h3>
            <p>1080×1350 PNG · ready for X, Instagram, or Discord</p>
          </div>
          <button type="button" className="icon-pill-btn" onClick={onClose} aria-label="Close share card">
            <X size={16} />
          </button>
        </div>

        <div className="share-card-preview-wrap">
          <canvas
            ref={canvasRef}
            className={`share-card-canvas${ready ? ' ready' : ''}`}
            aria-label={`${card.cls} move share card`}
          />
        </div>

        <div className="share-card-footer">
          <div className="share-theme-seg">
            <button
              type="button"
              className={theme === 'obsidian' ? 'active' : ''}
              onClick={() => setTheme('obsidian')}
            >
              Obsidian
            </button>
            <button
              type="button"
              className={theme === 'ivory' ? 'active' : ''}
              onClick={() => setTheme('ivory')}
            >
              Ivory
            </button>
            <button
              type="button"
              className={theme === 'pride' ? 'pride-active' : ''}
              onClick={() => setTheme('pride')}
            >
              Pride
            </button>
          </div>
          <div className="share-card-actions">
            <button type="button" className="ghost-btn sm" onClick={() => void handleCopy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
              <button type="button" className="ghost-btn sm" onClick={() => void handleNativeShare()}>
                <Share2 size={14} /> Share
              </button>
            )}
            <button type="button" className="primary-btn sm" onClick={() => void handleDownload()}>
              <Download size={14} /> Download PNG
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
