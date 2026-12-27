import { useEffect, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

interface CallbackSnapshot {
  urlError: string | null;
  isRecovery: boolean;
}

function readCallbackSnapshot(): CallbackSnapshot {
  const searchParams = new URLSearchParams(window.location.search);
  const hashString = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const hashParams = new URLSearchParams(hashString);

  const errorDescription =
    searchParams.get('error_description') ||
    hashParams.get('error_description') ||
    searchParams.get('error') ||
    hashParams.get('error');

  const type = searchParams.get('type') || hashParams.get('type');

  return {
    urlError: errorDescription,
    isRecovery: type === 'recovery'
  };
}

export function AuthCallbackPage() {
  const { user, loading, isPasswordRecovery } = useAuth();
  const navigate = useNavigate();
  const [snapshot] = useState<CallbackSnapshot>(readCallbackSnapshot);
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (snapshot.urlError) {
      return;
    }

    if (!loading && user) {
      const target = snapshot.isRecovery || isPasswordRecovery ? '/reset-password' : '/';
      navigate(target, { replace: true });
      return;
    }

    const timer = window.setTimeout(() => {
      setTimedOut(true);
    }, 10000);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isPasswordRecovery, loading, navigate, snapshot.isRecovery, snapshot.urlError, user]);

  const displayedError =
    snapshot.urlError ||
    (timedOut ? 'We could not finish signing you in. Please try again.' : null);

  return (
    <main className="center-screen">
      <section className="loading-card" role="status" aria-live="polite">
        {displayedError ? (
          <>
            <AlertCircle size={32} className="text-error" aria-hidden="true" />
            <h1>Sign-in did not complete</h1>
            <p className="muted-text">{displayedError}</p>
            <Link to="/login" className="btn btn-primary btn-full">
              Back to sign in
            </Link>
          </>
        ) : (
          <>
            <Loader2 size={32} className="spin" aria-hidden="true" />
            <h1>Finishing sign-in...</h1>
            <p className="muted-text">Securing your DocWatch session.</p>
          </>
        )}
      </section>
    </main>
  );
}