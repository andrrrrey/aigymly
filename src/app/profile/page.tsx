'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { BottomNav } from '@/components/BottomNav';
import { AuthSheet } from '@/components/auth/AuthSheet';
import { SubscriptionCard } from '@/components/SubscriptionCard';
import { SocialLinksBar } from '@/components/SocialLinksBar';
import { useAuth } from '@/store/auth';
import { ChevronRight, Settings, LogOut, CheckCircle, AlertCircle, Loader2, Send, Camera } from 'lucide-react';

// Downscale a picked image entirely on the client into a compact JPEG data URL,
// so it can be stored inline on the user record without a file backend.
async function fileToAvatarDataUrl(file: File, size = 256): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'));
    el.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_UNAVAILABLE');
  // Center-crop to a square, then draw into the fixed-size canvas.
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.82);
}

// Separate component to use useSearchParams inside Suspense
function BannerFromURL({ onBanner }: { onBanner: (b: 'verified' | 'error' | null) => void }) {
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams.get('verified') === '1') {
      onBanner('verified');
      window.history.replaceState({}, '', '/profile');
    } else if (searchParams.get('error') === 'invalid_token') {
      onBanner('error');
      window.history.replaceState({}, '', '/profile');
    }
  }, [searchParams, onBanner]);
  return null;
}

export default function ProfilePage() {
  const { user, loading, logout, hydrate, markEmailVerified, updateSex, updateUnits, updateAvatar } = useAuth();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [banner, setBanner] = useState<'verified' | 'error' | null>(null);
  const [resending, setResending] = useState(false);
  const [pin, setPin] = useState('');
  const [pinLoading, setPinLoading] = useState(false);
  const [pinError, setPinError] = useState('');
  const [resendDone, setResendDone] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState('');

  async function handleAvatarPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file later
    if (!file) return;
    setAvatarError('');
    if (!file.type.startsWith('image/')) {
      setAvatarError('Выберите изображение');
      return;
    }
    setAvatarBusy(true);
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      await updateAvatar(dataUrl);
    } catch {
      setAvatarError('Не удалось загрузить фото');
    } finally {
      setAvatarBusy(false);
    }
  }

  async function resendVerification() {
    setResending(true);
    setPinError('');
    setResendDone(false);
    try {
      const res = await fetch('/api/auth/resend-verification', { method: 'POST' });
      if (res.ok) {
        setPin('');
        setResendDone(true);
      }
    } finally {
      setResending(false);
    }
  }

  async function handlePinSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPinError('');
    setPinLoading(true);
    try {
      const res = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPinError(data.error === 'INVALID_PIN' ? 'Неверный или истёкший код' : 'Ошибка сервера');
        return;
      }
      markEmailVerified();
      await hydrate();
      setBanner('verified');
    } finally {
      setPinLoading(false);
    }
  }

  async function handleLogout() {
    if (!(await logout())) alert('Не удалось выйти: нет связи с сервером. Попробуйте ещё раз.');
  }

  const avatarLetter = user?.email?.[0]?.toUpperCase() ?? 'Г';

  return (
    <>
      <Suspense fallback={null}>
        <BannerFromURL onBanner={setBanner} />
      </Suspense>

      <header
        className="shrink-0 bg-white"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <div className="flex items-center justify-between px-5 py-3">
          <h1 className="font-display text-[28px] font-semibold tracking-tight text-ink-900">
            Профиль
          </h1>
          <button className="tappable -mr-2 grid h-9 w-9 place-items-center rounded-full text-ink-700">
            <Settings size={20} />
          </button>
        </div>
      </header>

      <main className="no-scrollbar flex-1 overflow-y-auto bg-white px-5 pb-24">
        {/* Banners */}
        {banner === 'verified' && (
          <div className="mb-4 flex items-center gap-2 rounded-2xl bg-marker-green/10 px-4 py-3 text-[13px] text-marker-green">
            <CheckCircle size={16} className="shrink-0" />
            <span>Email успешно подтверждён!</span>
            <button onClick={() => setBanner(null)} className="ml-auto text-marker-green/60">✕</button>
          </div>
        )}
        {banner === 'error' && (
          <div className="mb-4 flex items-center gap-2 rounded-2xl bg-marker-red/10 px-4 py-3 text-[13px] text-marker-red">
            <AlertCircle size={16} className="shrink-0" />
            <span>Ссылка для подтверждения устарела или недействительна.</span>
            <button onClick={() => setBanner(null)} className="ml-auto text-marker-red/60">✕</button>
          </div>
        )}

        {/* Avatar + info */}
        <div className="flex items-center gap-4 py-4">
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => user && fileInputRef.current?.click()}
              disabled={!user || avatarBusy}
              aria-label="Загрузить фото профиля"
              className="tappable grid h-16 w-16 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-brand to-brand-dark text-[22px] font-semibold text-white disabled:opacity-100"
            >
              {user?.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={user.avatarUrl} alt="Фото профиля" className="h-full w-full object-cover" />
              ) : (
                avatarLetter
              )}
              {avatarBusy && (
                <span className="absolute inset-0 grid place-items-center rounded-full bg-ink-900/40">
                  <Loader2 size={20} className="animate-spin text-white" />
                </span>
              )}
            </button>
            {user && !avatarBusy && (
              <span className="pointer-events-none absolute -bottom-0.5 -right-0.5 grid h-6 w-6 place-items-center rounded-full border-2 border-white bg-brand text-white">
                <Camera size={12} />
              </span>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleAvatarPick}
              className="hidden"
            />
          </div>
          <div className="min-w-0">
            {loading ? (
              <div className="h-4 w-32 animate-pulse rounded-full bg-ink-100" />
            ) : user ? (
              <>
                <h2 className="truncate text-[18px] font-semibold tracking-tight text-ink-900">
                  {user.email}
                </h2>
                {!user.emailVerified && (
                  <p className="text-[12px] text-marker-orange">Email не подтверждён</p>
                )}
              </>
            ) : (
              <>
                <h2 className="text-[18px] font-semibold tracking-tight text-ink-900">Гость</h2>
                <p className="text-[13px] text-ink-500">Войдите, чтобы синхронизировать данные</p>
              </>
            )}
          </div>
        </div>
        {avatarError && (
          <p className="-mt-2 mb-2 text-[12px] text-marker-red">{avatarError}</p>
        )}

        {/* Auth button */}
        {!loading && (
          user ? (
            <div className="mt-2 space-y-2">
              {!user.emailVerified && (
                <div className="rounded-2xl bg-marker-orange/10 px-4 py-3 space-y-3">
                  <p className="text-[13px] text-marker-orange">
                    Введите 4-значный код из письма на {user.email}
                  </p>
                  <form onSubmit={handlePinSubmit} className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={4}
                        placeholder="0000"
                        value={pin}
                        onChange={(e) => {
                          setPinError('');
                          setPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                        }}
                        className="w-24 rounded-xl border border-ink-200 bg-white px-3 py-2 text-center text-[18px] font-bold tracking-widest text-ink-900 focus:border-brand focus:outline-none"
                        required
                      />
                      <button
                        type="submit"
                        disabled={pinLoading || pin.length < 4}
                        className="flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-60"
                      >
                        {pinLoading ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                        Подтвердить
                      </button>
                    </div>
                    {pinError && <p className="text-[12px] text-marker-red">{pinError}</p>}
                  </form>
                  {resendDone ? (
                    <p className="text-[12px] text-marker-green">✓ Новый код отправлен на {user.email}</p>
                  ) : (
                    <button
                      onClick={resendVerification}
                      disabled={resending}
                      className="text-[12px] text-marker-orange underline-offset-2 underline disabled:opacity-60"
                    >
                      {resending ? 'Отправляем...' : 'Отправить код снова'}
                    </button>
                  )}
                </div>
              )}
              <button
                onClick={handleLogout}
                className="tappable flex w-full items-center justify-center gap-2 rounded-full border border-ink-200 py-3 text-[15px] font-semibold text-ink-700 transition-colors hover:bg-ink-50"
              >
                <LogOut size={18} />
                Выйти
              </button>
            </div>
          ) : (
            <button
              onClick={() => setSheetOpen(true)}
              className="tappable mt-2 flex w-full items-center justify-center rounded-full bg-brand py-3 text-[15px] font-semibold text-white shadow-fab"
            >
              Войти / Зарегистрироваться
            </button>
          )
        )}

        {user && (
          <div className="mt-6">
            <SubscriptionCard />
          </div>
        )}

        {user && (
          <div className="mt-3 space-y-3">
            <div className="rounded-2xl border border-ink-100 p-4">
              <div className="mb-2 text-[13px] font-medium text-ink-500">Пол</div>
              <div className="flex gap-2">
                {(['male', 'female'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => updateSex(s)}
                    className={`tappable flex-1 rounded-xl py-2.5 text-[14px] font-medium transition-colors ${
                      user.sex === s ? 'bg-brand text-white' : 'bg-ink-100 text-ink-700'
                    }`}
                  >
                    {s === 'male' ? 'Мужчина' : 'Женщина'}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-ink-100 p-4">
              <div className="mb-2 text-[13px] font-medium text-ink-500">Единицы измерения</div>
              <div className="flex gap-2">
                {([
                  { id: 'metric', label: 'Килограммы (кг)' },
                  { id: 'imperial', label: 'Фунты (lb)' },
                ] as const).map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => updateUnits(u.id)}
                    className={`tappable flex-1 rounded-xl py-2.5 text-[14px] font-medium transition-colors ${
                      (user.units ?? 'metric') === u.id ? 'bg-brand text-white' : 'bg-ink-100 text-ink-700'
                    }`}
                  >
                    {u.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 space-y-1">
          <ProfileRow label="Личные данные" />
          <ProfileRow label="Уведомления" />
          <ProfileRow label="Помощь и поддержка" />
        </div>

        <SocialLinksBar />
      </main>

      <BottomNav />
      <AuthSheet open={sheetOpen} onClose={() => setSheetOpen(false)} />
    </>
  );
}

function ProfileRow({ label }: { label: string }) {
  return (
    <button className="tappable flex w-full items-center justify-between rounded-xl px-3 py-3.5 text-left hover:bg-ink-50">
      <span className="text-[15px] font-medium text-ink-900">{label}</span>
      <ChevronRight size={18} className="text-ink-300" />
    </button>
  );
}
