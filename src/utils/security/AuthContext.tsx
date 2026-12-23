/**
 * AuthContext.tsx (modo local/desktop - sin autenticación remota)
 * En el modo Tauri + SQLite no hay login con Supabase.
 * El "usuario" es el operador local, siempre autenticado como ADMIN.
 */
import React, { createContext, useContext, useEffect, useState } from 'react';
import { getCompanyContext, invalidateCompanyContext } from '@/utils/db/companyContext';
import type { UserRole } from '@/core/domain/security/types';

interface AuthMembership {
  companyId: string;
  role: UserRole;
  fullName: string | null;
}

interface AuthContextType {
  user: { id: string; email: string } | null;
  membership: AuthMembership | null;
  loading: boolean;
  // No-op para compatibilidad con código existente
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ needsEmailConfirmation: boolean }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [membership, setMembership] = useState<AuthMembership | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const ctx = await getCompanyContext();
        if (ctx) {
          setMembership({
            companyId: ctx.companyId,
            role: 'ADMIN' as UserRole,
            fullName: 'Operador Local',
          });
        }
      } catch (err) {
        console.error('[AuthContext] Error inicializando contexto local:', err);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const signIn = async (_email: string, _password: string) => {
    // En modo local no hay autenticación. No-op.
  };

  const signUp = async (_email: string, _password: string, _fullName: string) => {
    return { needsEmailConfirmation: false };
  };

  const signOut = async () => {
    invalidateCompanyContext();
    setMembership(null);
  };

  const localUser = membership ? { id: 'local-user', email: 'operador@local' } : null;

  return (
    <AuthContext.Provider value={{ user: localUser, membership, loading, signIn, signUp, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}
