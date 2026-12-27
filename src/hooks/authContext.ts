import { createContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { GoogleConnection, Profile } from '../types/database';

export interface SignUpResult {
  error: string | null;
  needsConfirmation: boolean;
}

export interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  googleConnection: GoogleConnection | null;
  loading: boolean;
  isConfigured: boolean;
  isPasswordRecovery: boolean;
  accountNotice: string | null;
  signInWithGoogle: () => Promise<string | null>;
  signInWithEmail: (email: string, password: string) => Promise<string | null>;
  signUpWithEmail: (email: string, password: string, fullName: string) => Promise<SignUpResult>;
  sendPasswordReset: (email: string) => Promise<string | null>;
  updatePassword: (newPassword: string) => Promise<string | null>;
  signOut: () => Promise<string | null>;
  refreshAccountData: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);