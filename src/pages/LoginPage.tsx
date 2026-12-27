import { useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Mail,
  ShieldCheck
} from 'lucide-react';
import { Navigate, useLocation } from 'react-router-dom';
import { GoogleLogo } from '../components/GoogleLogo';
import { useAuth } from '../hooks/useAuth';

type AuthMode = 'signin' | 'signup' | 'reset';

function getRedirectTarget(state: unknown): string {
  if (typeof state === 'object' && state !== null && 'from' in state) {
    const candidate = (state as { from: unknown }).from;
    if (typeof candidate === 'string' && candidate.startsWith('/') && !candidate.startsWith('//')) {
      return candidate;
    }
  }
  return '/';
}

export function LoginPage() {
  const {
    user,
    loading,
    isConfigured,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset
  } = useAuth();
  const location = useLocation();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  if (isConfigured && !loading && user) {
    return <Navigate to={getRedirectTarget(location.state)} replace />;
  }

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    setErrorMessage(null);
    setSuccessMessage(null);
  }

  async function handleGoogleClick() {
    setErrorMessage(null);
    setSuccessMessage(null);
    setGoogleBusy(true);
    const err = await signInWithGoogle();
    if (err) {
      setErrorMessage(err);
      setGoogleBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!email.trim()) {
      setErrorMessage('Please enter your email address.');
      return;
    }

    if (mode !== 'reset' && password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }

    if (mode === 'signup' && !fullName.trim()) {
      setErrorMessage('Please enter your name.');
      return;
    }

    setSubmitting(true);

    if (mode === 'signin') {
      const err = await signInWithEmail(email, password);
      if (err) {
        setErrorMessage(err);
      }
      setSubmitting(false);
      return;
    }

    if (mode === 'signup') {
      const result = await signUpWithEmail(email, password, fullName);
      if (result.error) {
        setErrorMessage(result.error);
      } else if (result.needsConfirmation) {
        setSuccessMessage(
          'Account created! Check your email inbox and click the confirmation link to sign in.'
        );
        setPassword('');
      }
      setSubmitting(false);
      return;
    }

    const err = await sendPasswordReset(email);
    if (err) {
      setErrorMessage(err);
    } else {
      setSuccessMessage('Password reset link sent. Check your email inbox (and spam folder).');
    }
    setSubmitting(false);
  }

  let submitLabel = 'Sign in with email';
  if (mode === 'signup') {
    submitLabel = 'Create account';
  } else if (mode === 'reset') {
    submitLabel = 'Send reset link';
  }

  return (
    <main className="center-screen">
      <section className="auth-card" aria-labelledby="docwatch-login-heading">
        <div className="brand-header">
          <span className="logo-mark logo-mark-lg" aria-hidden="true">
            <Activity size={24} />
          </span>
          <div>
            <h1 id="docwatch-login-heading">DocWatch</h1>
            <p className="muted-text">Live file &amp; link change tracker</p>
          </div>
        </div>

        {!isConfigured && (
          <div className="banner banner-info" role="status">
            <ShieldCheck size={18} aria-hidden="true" />
            <span>
              Preview mode: connect your Supabase project in the next step to activate sign-in.
            </span>
          </div>
        )}

        <button
          type="button"
          className="btn btn-google btn-full"
          onClick={() => {
            void handleGoogleClick();
          }}
          disabled={googleBusy || submitting}
        >
          {googleBusy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : <GoogleLogo />}
          <span>{googleBusy ? 'Opening Google...' : 'Continue with Google'}</span>
        </button>

        <div className="divider">
          <span>or use email</span>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="Account options">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            className={mode === 'signin' ? 'mode-tab active' : 'mode-tab'}
            onClick={() => switchMode('signin')}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className={mode === 'signup' ? 'mode-tab active' : 'mode-tab'}
            onClick={() => switchMode('signup')}
          >
            Create account
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'reset'}
            className={mode === 'reset' ? 'mode-tab active' : 'mode-tab'}
            onClick={() => switchMode('reset')}
          >
            Reset
          </button>
        </div>

        {errorMessage && (
          <div className="banner banner-error" role="alert">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {successMessage && (
          <div className="banner banner-success" role="status">
            <CheckCircle2 size={18} aria-hidden="true" />
            <span>{successMessage}</span>
          </div>
        )}

        <form
          className="form-stack"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          noValidate
        >
          {mode === 'signup' && (
            <div className="field">
              <label htmlFor="auth-name">Full name</label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                placeholder="Your name"
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                required
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Email address</label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              placeholder="you@example.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>

          {mode !== 'reset' && (
            <div className="field">
              <div className="label-row">
                <label htmlFor="auth-password">Password</label>
                {mode === 'signin' && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => switchMode('reset')}
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="password-input">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={8}
                  required
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? (
                    <EyeOff size={18} aria-hidden="true" />
                  ) : (
                    <Eye size={18} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={submitting || googleBusy}
          >
            {submitting ? (
              <Loader2 size={18} className="spin" aria-hidden="true" />
            ) : (
              <Mail size={18} aria-hidden="true" />
            )}
            <span>{submitting ? 'Please wait...' : submitLabel}</span>
            {!submitting && <ArrowRight size={16} aria-hidden="true" />}
          </button>
        </form>

        <p className="auth-footnote">
          Each user sees only their own files and history. Email users can link Google Drive inside
          Settings after signing in.
        </p>
      </section>
    </main>
  );
}