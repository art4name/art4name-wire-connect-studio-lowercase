import React, { useState } from 'react';
import { Eye, EyeOff, Lock, ArrowRight, AlertCircle } from 'lucide-react';

interface PassphraseGateProps {
  onUnlock: (isProducer: boolean) => void;
}

const CUSTOMER_PASSPHRASE = 'art4name';
const PRODUCER_PASSPHRASE = 'studio4name';

export const PassphraseGate: React.FC<PassphraseGateProps> = ({ onUnlock }) => {
  const [passphrase, setPassphrase] = useState('');
  const [showText, setShowText] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = passphrase.normalize('NFKC').trim().toLowerCase();
    if (normalized === PRODUCER_PASSPHRASE) {
      setError(null);
      onUnlock(true);
    } else if (normalized === CUSTOMER_PASSPHRASE) {
      setError(null);
      onUnlock(false);
    } else {
      setError('Incorrect passcode. Please try again.');
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
            <Lock className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Letter Join Studio
            </h1>
            <p className="text-sm text-slate-500">
              Enter your passcode to open the preview studio
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5" noValidate>
          <div>
            <label
              htmlFor="passphrase-input"
              className="block text-sm font-medium text-slate-700 mb-2"
            >
              Passcode
            </label>
            <div className="relative">
              <input
                id="passphrase-input"
                type={showText ? 'text' : 'password'}
                value={passphrase}
                onChange={(e) => {
                  setPassphrase(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter passcode"
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'passphrase-error' : undefined}
                className="w-full h-11 pl-3.5 pr-11 text-base bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowText((prev) => !prev)}
                aria-label={showText ? 'Hide passcode' : 'Show passcode'}
                className="absolute right-1.5 top-1.5 w-8 h-8 flex items-center justify-center rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                {showText ? (
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>

            {error && (
              <div
                id="passphrase-error"
                role="alert"
                className="mt-2.5 flex items-center gap-2 text-sm text-red-700"
              >
                <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}
          </div>

          <button
            type="submit"
            className="w-full h-11 px-4 bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer"
          >
            <span>Open</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </div>
  );
};
