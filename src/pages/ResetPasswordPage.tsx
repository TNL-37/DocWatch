import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Loader2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

export function ResetPasswordPage() {
  const { user, loading, updatePassword } = useAuth();
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (newPassword.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage('Both passwords must match.');
      return;
    }

    setSubmitting(true);
    const err = await updatePassword(newPassword);
    setSubmitting(false);

    if (err) {
      setErrorMessage(err);
      return;
    }

    setSaved(true);
    window.setTimeout(() => {
      navigate('/', { replace: true });
    }, 1500);
  }

  if (loading) {
    return (
      <main className="center-screen" role="status">
        <div className="loading-card">
          <Loader2 size={28} className="spin" aria-hidden="true" />
          <p>Verifying reset link...</p>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="center-screen">
        <section className="auth-card">
          <div className="brand-header">
            <span className="logo-mark logo-mark-lg" aria-hidden="true">
              <KeyRound size={22} />
            </span>
            <div>
              <h1>Reset link needed</h1>
              <p className="muted-text">Open the link from your email to set a new password.</p>
            </div>
          </div>
          <Link to="/login" className="btn btn-primary btn-full">
            Go to sign in
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="center-screen">
      <section className="auth-card" aria-labelledby="reset-heading">
        <div className="brand-header">
          <span className="logo-mark logo-mark-lg" aria-hidden="true">
            <KeyRound size={22} />
          </span>
          <div>
            <h1 id="reset-heading">Set new password</h1>
            <p className="muted-text">Choose a strong password for {user.email}</p>
          </div>
        </div>

        {errorMessage && (
          <div className="banner banner-error" role="alert">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {saved && (
          <div className="banner banner-success" role="status">
            <CheckCircle2 size={18} aria-hidden="true" />
            <span>Password updated! Taking you to DocWatch...</span>
          </div>
        )}

        <form
          className="form-stack"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          noValidate
        >
          <div className="field">
            <label htmlFor="new-password">New password</label>
            <input
              id="new-password"
              type="password"
              autoComplete="new-password"
              placeholder="At least 8 characters"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              minLength={8}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="confirm-password">Confirm new password</label>
            <input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              placeholder="Re-enter your new password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              minLength={8}
              required
            />
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={submitting || saved}>
            {submitting && <Loader2 size={18} className="spin" aria-hidden="true" />}
            <span>{submitting ? 'Saving...' : 'Update password'}</span>
          </button>
        </form>
      </section>
    </main>
  );
}