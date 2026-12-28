import React, { useEffect, useState } from 'react';
import { Download, Share, PlusSquare, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    nav.standalone === true
  );
}

function isIosDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent;
  const isIPhoneIPad = /iPad|iPhone|iPod/.test(ua);
  // iPadOS 13+ reports Macintosh in UA but has touch points
  const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isIPhoneIPad || isIPadOS;
}

export const InstallAppButton: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState<boolean>(() => isStandaloneMode());
  const [showInstructions, setShowInstructions] = useState(false);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    setIos(isIosDevice());

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setShowInstructions(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  if (installed) return null;

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setInstalled(true);
      }
      setDeferredPrompt(null);
      return;
    }
    setShowInstructions(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        className="mt-3 w-full py-2.5 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-[#d4af37]/30 hover:border-[#d4af37]/60 text-[#f3efe6] text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
      >
        <Download className="w-3.5 h-3.5 text-[#d4af37]" />
        <span>Install Crucible 147 App (Phone / iPad)</span>
      </button>

      {showInstructions && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowInstructions(false)}
        >
          <div
            className="max-w-sm w-full bg-[#0e1712] border border-[#d4af37]/45 rounded-2xl p-5 shadow-2xl text-[#f3efe6]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <img
                  src="./icons/icon-192.png"
                  alt="Crucible 147"
                  className="w-8 h-8 rounded-lg border border-[#d4af37]/30"
                />
                <div>
                  <h3 className="text-sm font-bold text-white leading-tight">Install Crucible 147</h3>
                  <p className="text-[11px] text-[#a9b4ad]">Free · Plays fullscreen &amp; offline</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInstructions(false)}
                className="p-1 rounded-lg text-[#9ca8a0] hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {ios ? (
              <ol className="space-y-2.5 text-xs text-[#d6dcd8] leading-relaxed">
                <li className="flex items-start gap-2.5 bg-black/30 rounded-xl p-2.5 border border-white/10">
                  <Share className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                  <span>
                    1. Open this link in <strong>Safari</strong>, then tap the{' '}
                    <strong>Share</strong> button.
                  </span>
                </li>
                <li className="flex items-start gap-2.5 bg-black/30 rounded-xl p-2.5 border border-white/10">
                  <PlusSquare className="w-4 h-4 text-[#d4af37] shrink-0 mt-0.5" />
                  <span>
                    2. Scroll down and tap <strong>Add to Home Screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5 bg-black/30 rounded-xl p-2.5 border border-white/10">
                  <Download className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    3. Tap <strong>Add</strong> — Crucible 147 will appear on your home screen like
                    an app.
                  </span>
                </li>
              </ol>
            ) : (
              <div className="space-y-2.5 text-xs text-[#d6dcd8] leading-relaxed">
                <p className="bg-black/30 rounded-xl p-2.5 border border-white/10">
                  <strong>iPhone / iPad (Safari):</strong> Tap <strong>Share</strong> →{' '}
                  <strong>Add to Home Screen</strong> → <strong>Add</strong>.
                </p>
                <p className="bg-black/30 rounded-xl p-2.5 border border-white/10">
                  <strong>Android (Chrome):</strong> Tap the menu (<strong>⋮</strong>) →{' '}
                  <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowInstructions(false)}
              className="mt-4 w-full py-2 rounded-xl bg-[#d4af37] text-[#0e1712] text-xs font-bold hover:brightness-105 transition cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
