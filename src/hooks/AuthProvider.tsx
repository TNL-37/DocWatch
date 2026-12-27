import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { appEnv } from '../lib/env';
import { supabase } from '../lib/supabase';
import {
  parseGoogleConnection,
  parseProfile,
  type GoogleConnection,
  type Profile
} from '../types/database';
import { AuthContext, type AuthContextValue, type SignUpResult } from './authContext';

function isMissingTableCode(code: string | undefined): boolean {
  return code === '42P01' || code === 'PGRST205';
}

interface AccountFetchResult {
  profile: Profile | null;
  googleConnection: GoogleConnection | null;
  notice: string | null;
}

async function fetchAccountData(userId: string): Promise<AccountFetchResult> {
  if (!supabase) {
    return { profile: null, googleConnection: null, notice: null };
  }

  const [profileRes, connectionRes] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, email, full_name, avatar_url, timezone, created_at')
      .eq('id', userId)
      .maybeSingle(),
    supabase
      .from('google_connections')
      .select('user_id, google_email, scopes, status, has_drive_readonly, last_error, connected_at, updated_at')
      .eq('user_id', userId)
      .maybeSingle()
  ]);

  let notice: string | null = null;
  if (profileRes.error && !isMissingTableCode(profileRes.error.code)) {
    notice = profileRes.error.message;
  } else if (connectionRes.error && !isMissingTableCode(connectionRes.error.code)) {
    notice = connectionRes.error.message;
  } else if (
    isMissingTableCode(profileRes.error?.code) ||
    isMissingTableCode(connectionRes.error?.code)
  ) {
    notice = 'Database tables are not created yet. We will run the SQL setup in the next step.';
  }

  return {
    profile: profileRes.error ? null : parseProfile(profileRes.data),
    googleConnection: connectionRes.error ? null : parseGoogleConnection(connectionRes.data),
    notice
  };
}

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [googleConnection, setGoogleConnection] = useState<GoogleConnection | null>(null);
  const [loading, setLoading] = useState<boolean>(supabase !== null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);
  const [accountNotice, setAccountNotice] = useState<string | null>(null);

  const loadAccount = useCallback(async (userId: string) => {
    const result = await fetchAccountData(userId);
    setProfile(result.profile);
    setGoogleConnection(result.googleConnection);
    setAccountNotice(result.notice);
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      return;
    }

    let isMounted = true;

    async function bootstrapSession() {
      const { data, error } = await client!.auth.getSession();
      if (!isMounted) {
        return;
      }

      if (error || !data.session) {
        setSession(null);
        setUser(null);
        setProfile(null);
        setGoogleConnection(null);
        setAccountNotice(error ? error.message : null);
        setLoading(false);
        return;
      }

      setSession(data.session);
      setUser(data.session.user);
      const account = await fetchAccountData(data.session.user.id);
      if (!isMounted) {
        return;
      }
      setProfile(account.profile);
      setGoogleConnection(account.googleConnection);
      setAccountNotice(account.notice);
      setLoading(false);
    }

    void bootstrapSession();

    const { data: subscriptionData } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) {
        return;
      }

      setSession(nextSession);
      setUser(nextSession?.user ?? null);

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false);
        setProfile(null);
        setGoogleConnection(null);
        setAccountNotice(null);
        setLoading(false);
        return;
      }

      if (nextSession?.user) {
        void fetchAccountData(nextSession.user.id).then((account) => {
          if (!isMounted) {
            return;
          }
          setProfile(account.profile);
          setGoogleConnection(account.googleConnection);
          setAccountNotice(account.notice);
          setLoading(false);
        });
      } else {
        setProfile(null);
        setGoogleConnection(null);
        setLoading(false);
      }
    });

    return () => {
      isMounted = false;
      subscriptionData.subscription.unsubscribe();
    };
  }, []);

  const refreshAccountData = useCallback(async () => {
    if (!user) {
      return;
    }
    await loadAccount(user.id);
  }, [loadAccount, user]);

  const signInWithGoogle = useCallback(async (): Promise<string | null> => {
    if (!supabase) {
      return 'Supabase is not connected yet. Finish adding your Supabase settings first.';
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        queryParams: {
          prompt: 'select_account'
        }
      }
    });
    return error ? error.message : null;
  }, []);

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<string | null> => {
      if (!supabase) {
        return 'Supabase is not connected yet. Finish adding your Supabase settings first.';
      }
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      return error ? error.message : null;
    },
    []
  );

  const signUpWithEmail = useCallback(
    async (email: string, password: string, fullName: string): Promise<SignUpResult> => {
      if (!supabase) {
        return {
          error: 'Supabase is not connected yet. Finish adding your Supabase settings first.',
          needsConfirmation: false
        };
      }
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback`,
          data: {
            full_name: fullName.trim()
          }
        }
      });
      if (error) {
        return { error: error.message, needsConfirmation: false };
      }
      return {
        error: null,
        needsConfirmation: data.session === null
      };
    },
    []
  );

  const sendPasswordReset = useCallback(async (email: string): Promise<string | null> => {
    if (!supabase) {
      return 'Supabase is not connected yet. Finish adding your Supabase settings first.';
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/callback?type=recovery`
    });
    return error ? error.message : null;
  }, []);

  const updatePassword = useCallback(async (newPassword: string): Promise<string | null> => {
    if (!supabase) {
      return 'Supabase is not connected yet.';
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (!error) {
      setIsPasswordRecovery(false);
    }
    return error ? error.message : null;
  }, []);

  const signOut = useCallback(async (): Promise<string | null> => {
    if (!supabase) {
      return null;
    }
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    return error ? error.message : null;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      profile,
      googleConnection,
      loading,
      isConfigured: appEnv.isSupabaseConfigured,
      isPasswordRecovery,
      accountNotice,
      signInWithGoogle,
      signInWithEmail,
      signUpWithEmail,
      sendPasswordReset,
      updatePassword,
      signOut,
      refreshAccountData
    }),
    [
      accountNotice,
      googleConnection,
      isPasswordRecovery,
      loading,
      profile,
      refreshAccountData,
      sendPasswordReset,
      session,
      signInWithEmail,
      signInWithGoogle,
      signOut,
      signUpWithEmail,
      updatePassword,
      user
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}